const baileys = require('@whiskeysockets/baileys');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  Browsers,
  makeCacheableSignalKeyStore
} = baileys;
const pino = require('pino');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');

class WhatsAppService {
  constructor() {
    this.sock = null;
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr_ready' | 'connected'
    this.statusMessage = 'Initializing WhatsApp...';
    this.lastError = null;
    this.qrDataUrl = null;
    this.rawQr = null;
    this.userInfo = null;
    this.groups = [];
    this.eventListeners = [];
    this.authFolder = path.join(__dirname, 'auth_info_baileys');
    this.isInitializing = false;
    this.reconnectTimer = null;
  }

  onEvent(callback) {
    this.eventListeners.push(callback);
  }

  emitEvent(type, data) {
    this.eventListeners.forEach(listener => {
      try {
        listener(type, data);
      } catch (err) {
        console.error('Error in event listener:', err);
      }
    });
  }

  cleanupSocket() {
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.end(undefined);
      } catch (e) {}
      this.sock = null;
    }
  }

  scheduleReconnect(delayMs = 3000) {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.init();
    }, delayMs);
  }

  async resolveWaVersion() {
    try {
      if (typeof fetchLatestWaWebVersion === 'function') {
        const res = await fetchLatestWaWebVersion();
        if (res && Array.isArray(res.version) && res.version.length === 3) {
          return res.version;
        }
      }
    } catch (e) {}

    try {
      if (typeof fetchLatestBaileysVersion === 'function') {
        const res = await fetchLatestBaileysVersion();
        if (res && Array.isArray(res.version) && res.version.length === 3) {
          return res.version;
        }
      }
    } catch (e) {}

    return undefined;
  }

  async init() {
    if (this.isInitializing) return;
    this.isInitializing = true;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      this.cleanupSocket();

      this.status = 'connecting';
      this.statusMessage = 'Connecting to WhatsApp servers...';
      this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });

      const { state, saveCreds } = await useMultiFileAuthState(this.authFolder);
      const version = await this.resolveWaVersion();
      const silentLogger = pino({ level: 'silent' });

      const authConfig = typeof makeCacheableSignalKeyStore === 'function'
        ? {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, silentLogger)
          }
        : state;

      const socketConfig = {
        logger: silentLogger,
        printQRInTerminal: false,
        auth: authConfig,
        browser: Browsers && typeof Browsers.ubuntu === 'function'
          ? Browsers.ubuntu('Chrome')
          : ['Ubuntu', 'Chrome', '20.0.04'],
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000
      };

      if (version) {
        socketConfig.version = version;
        console.log(`[WhatsApp] Initializing socket with WA v${version.join('.')}`);
      } else {
        console.log('[WhatsApp] Initializing socket with bundled WA version');
      }

      const sock = makeWASocket(socketConfig);
      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        // Ignore stale socket events if a newer socket was created
        if (this.sock !== sock) return;

        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.status = 'qr_ready';
          this.statusMessage = 'Scan QR code with WhatsApp';
          this.lastError = null;
          this.rawQr = qr;
          try {
            this.qrDataUrl = await QRCode.toDataURL(qr);
          } catch (err) {
            console.error('Error generating QR DataURL:', err);
          }
          this.emitEvent('qr', { qrDataUrl: this.qrDataUrl, raw: qr });
          this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });
        }

        if (connection === 'close') {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const errMsg = lastDisconnect?.error?.message || '';
          console.log(`[WhatsApp] Connection closed (code=${statusCode || 'unknown'}): ${errMsg}`);

          this.qrDataUrl = null;
          this.rawQr = null;
          this.userInfo = null;
          this.groups = [];

          if (statusCode === DisconnectReason.restartRequired) {
            this.status = 'connecting';
            this.statusMessage = 'Completing WhatsApp pairing...';
            this.lastError = null;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(500);
          } else if (
            statusCode === DisconnectReason.loggedOut ||
            statusCode === 401 ||
            statusCode === 405 ||
            statusCode === DisconnectReason.badSession
          ) {
            console.log(`[WhatsApp] Clearing session files due to code ${statusCode} and requesting fresh QR...`);
            this.clearAuthFiles();
            this.status = 'connecting';
            this.statusMessage = 'Resetting session, generating fresh QR...';
            this.lastError = statusCode ? `Session reset (code ${statusCode})` : null;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(1500);
          } else {
            this.status = 'disconnected';
            this.statusMessage = 'Refreshing QR code...';
            this.lastError = statusCode ? `Disconnected (code ${statusCode})` : null;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(3000);
          }
        } else if (connection === 'open') {
          this.status = 'connected';
          this.statusMessage = 'Connected';
          this.lastError = null;
          this.qrDataUrl = null;
          this.rawQr = null;

          const userJid = sock.user?.id || '';
          const phone = userJid.split(':')[0] || userJid.split('@')[0];
          const name = sock.user?.name || phone;

          this.userInfo = { id: userJid, phone, name };
          console.log(`WhatsApp connected successfully as: ${name} (${phone})`);

          // Fetch groups
          await this.refreshGroups();

          this.emitEvent('connected', {
            userInfo: this.userInfo,
            groups: this.groups
          });
          this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });
        }
      });
    } catch (err) {
      console.error('Failed to initialize WhatsApp socket:', err);
      this.status = 'disconnected';
      this.statusMessage = 'Retrying connection...';
      this.lastError = err.message;
      this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, error: err.message });
      this.scheduleReconnect(5000);
    } finally {
      this.isInitializing = false;
    }
  }

  async refreshGroups() {
    if (!this.sock || this.status !== 'connected') {
      return [];
    }

    try {
      const groupData = await this.sock.groupFetchAllParticipating();
      const list = Object.values(groupData).map(g => ({
        id: g.id,
        name: g.subject || 'Unnamed Group',
        desc: g.desc || '',
        participantsCount: g.participants ? g.participants.length : 0
      }));

      list.sort((a, b) => a.name.localeCompare(b.name));
      this.groups = list;
      return list;
    } catch (err) {
      console.error('Error fetching participating groups:', err);
      return [];
    }
  }

  async sendMessage(toJid, messageText) {
    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected! Please scan the QR code first.');
    }

    if (!toJid) {
      throw new Error('No recipient or WhatsApp group selected!');
    }

    // Normalise JID if needed
    let cleanJid = toJid.trim();
    if (!cleanJid.includes('@')) {
      if (cleanJid.includes('-') || cleanJid.length > 15) {
        cleanJid = `${cleanJid}@g.us`;
      } else {
        cleanJid = `${cleanJid}@s.whatsapp.net`;
      }
    }

    const result = await this.sock.sendMessage(cleanJid, { text: messageText });
    return result;
  }

  clearAuthFiles() {
    try {
      if (fs.existsSync(this.authFolder)) {
        fs.rmSync(this.authFolder, { recursive: true, force: true });
        console.log('Cleared auth session files.');
      }
    } catch (e) {
      console.error('Error clearing auth files:', e);
    }
  }

  async resetSession() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
    this.clearAuthFiles();
    this.status = 'connecting';
    this.statusMessage = 'Generating fresh QR code...';
    this.lastError = null;
    this.userInfo = null;
    this.qrDataUrl = null;
    this.rawQr = null;
    this.groups = [];
    this.isInitializing = false;
    this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });
    await this.init();
  }

  async disconnect() {
    try {
      if (this.sock) {
        await this.sock.logout().catch(() => {});
      }
    } catch (e) {
      console.error('Error during logout:', e);
    } finally {
      this.cleanupSocket();
      this.clearAuthFiles();
      this.status = 'disconnected';
      this.statusMessage = 'Logged out. Generating new QR...';
      this.userInfo = null;
      this.qrDataUrl = null;
      this.rawQr = null;
      this.groups = [];
      this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });
      this.scheduleReconnect(1200);
    }
  }

  getStatus() {
    return {
      status: this.status,
      statusMessage: this.statusMessage,
      lastError: this.lastError,
      qrDataUrl: this.qrDataUrl,
      userInfo: this.userInfo,
      groupsCount: this.groups.length
    };
  }
}

module.exports = new WhatsAppService();
