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
    this.waVersion = null;
    this.qrDataUrl = null;
    this.rawQr = null;
    this.pairingCode = null;
    this.userInfo = null;
    this.groups = [];
    this.eventListeners = [];
    this.authFolder = path.join(__dirname, 'auth_info_baileys');
    this.isInitializing = false;
    this.reconnectTimer = null;
    this.consecutive405 = 0;
    this.consecutive403 = 0;
    this.connectionHistory = [];
    this.sentMessages = new Map();
  }

  recordHistory(event, statusCode = null, message = '') {
    // Avoid flooding history with repetitive unscanned QR timeouts so real disconnect causes stay visible
    const isQrTimeout = statusCode === 408 && String(message).includes('QR refs attempts ended');
    if (isQrTimeout && this.connectionHistory.length > 0 && this.connectionHistory[0].statusCode === 408 && String(this.connectionHistory[0].message).includes('QR refs')) {
      this.connectionHistory[0].time = new Date().toISOString();
      this.connectionHistory[0].count = (this.connectionHistory[0].count || 1) + 1;
      return;
    }
    this.connectionHistory.unshift({
      time: new Date().toISOString(),
      event,
      statusCode,
      message
    });
    if (this.connectionHistory.length > 30) {
      this.connectionHistory = this.connectionHistory.slice(0, 30);
    }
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
        this.sock.end(undefined);
      } catch (e) { }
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
    // 1. Live WhatsApp Web sw.js client_revision (must check isLatest === true!)
    try {
      if (typeof fetchLatestWaWebVersion === 'function') {
        const res = await fetchLatestWaWebVersion();
        if (res && res.isLatest === true && Array.isArray(res.version) && res.version.length === 3) {
          console.log(`[WhatsApp] Fetched live WA Web version: ${res.version.join('.')}`);
          return res.version;
        }
        console.log('[WhatsApp] fetchLatestWaWebVersion returned stale/non-latest:', res?.error?.message || res?.version);
      }
    } catch (e) {
      console.log('[WhatsApp] fetchLatestWaWebVersion failed:', e.message);
    }

    // 2. Baileys repo latest version (must check isLatest === true!)
    try {
      if (typeof fetchLatestBaileysVersion === 'function') {
        const res = await fetchLatestBaileysVersion();
        if (res && res.isLatest === true && Array.isArray(res.version) && res.version.length === 3) {
          console.log(`[WhatsApp] Fetched Baileys version: ${res.version.join('.')}`);
          return res.version;
        }
      }
    } catch (e) {
      console.log('[WhatsApp] fetchLatestBaileysVersion failed:', e.message);
    }

    // 3. Direct fetch from Baileys baileys-version.json
    try {
      const resp = await fetch('https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/baileys-version.json');
      if (resp.ok) {
        const data = await resp.json();
        if (data && Array.isArray(data.version) && data.version.length === 3) {
          console.log(`[WhatsApp] Fetched version from baileys-version.json: ${data.version.join('.')}`);
          return data.version;
        }
      }
    } catch (e) { }

    // 4. Current fallback WA Web revision
    return [2, 3000, 1056685290];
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
      this.waVersion = version.join('.');
      const silentLogger = pino({ level: 'silent' });

      const authConfig = typeof makeCacheableSignalKeyStore === 'function'
        ? {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, silentLogger)
        }
        : state;

      const browserSignature = Browsers && typeof Browsers.macOS === 'function'
        ? Browsers.macOS('Chrome')
        : ['Mac OS', 'Chrome', '125.0.0.0'];

      console.log(`[WhatsApp] Initializing socket with WA v${this.waVersion}, browser=${JSON.stringify(browserSignature)}`);

      const sock = makeWASocket({
        version,
        logger: silentLogger,
        printQRInTerminal: false,
        auth: authConfig,
        browser: browserSignature,
        countryCode: 'IN',
        syncFullHistory: false,
        markOnlineOnConnect: false,
        keepAliveIntervalMs: 25000,
        retryRequestDelayMs: 2000,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        getMessage: async (key) => {
          if (key?.id && this.sentMessages.has(key.id)) {
            return this.sentMessages.get(key.id);
          }
          return undefined;
        }
      });

      this.sock = sock;

      sock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch (e) {
          console.error('[WhatsApp] Error saving creds:', e);
        }
      });

      sock.ev.on('connection.update', async (update) => {
        // Ignore stale socket events if a newer socket was created
        if (this.sock !== sock) return;

        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.consecutive405 = 0;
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
          const errData = lastDisconnect?.error?.data ? JSON.stringify(lastDisconnect.error.data) : '';
          // Note: Baileys QR pairing sets creds.me.id (not creds.registered), so check me.id || registered
          const isRegistered = Boolean(sock.authState?.creds?.me?.id || sock.authState?.creds?.registered);
          const fullDetail = `${errMsg}${errData ? ' data=' + errData : ''} (paired=${isRegistered})`;
          console.log(`[WhatsApp] Connection closed (code=${statusCode || 'unknown'}): ${fullDetail}`);
          this.recordHistory('close', statusCode, fullDetail);

          this.qrDataUrl = null;
          this.rawQr = null;
          this.userInfo = null;
          this.groups = [];

          if (statusCode === DisconnectReason.restartRequired) {
            this.consecutive405 = 0;
            this.consecutive403 = 0;
            this.status = 'connecting';
            this.statusMessage = 'Completing WhatsApp pairing...';
            this.lastError = null;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(500);
          } else if (
            statusCode === DisconnectReason.loggedOut ||
            statusCode === 401
          ) {
            console.log(`[WhatsApp] Session explicitly logged out (code ${statusCode}). Clearing auth files and requesting fresh QR...`);
            this.consecutive405 = 0;
            this.consecutive403 = 0;
            if (isRegistered) {
              this.emitEvent('session_lost', { statusCode, detail: fullDetail });
            }
            this.clearAuthFiles();
            this.pairingCode = null;
            this.status = 'connecting';
            this.statusMessage = `Logged out (code ${statusCode}), generating fresh QR...`;
            this.lastError = `Code ${statusCode}: ${fullDetail}`;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(1500);
          } else if (statusCode === 403) {
            this.consecutive403++;
            const delayMs = Math.min(30000, 3000 * this.consecutive403);
            if (!isRegistered || this.consecutive403 >= 3) {
              console.log(`[WhatsApp] Clearing auth files after code 403 (attempt ${this.consecutive403}, registered=${isRegistered})...`);
              if (isRegistered) {
                this.emitEvent('session_lost', { statusCode, detail: fullDetail });
              }
              this.clearAuthFiles();
              this.pairingCode = null;
              this.statusMessage = 'Session forbidden (403), resetting QR...';
            } else {
              console.log(`[WhatsApp] Transient 403 on registered session (attempt ${this.consecutive403}); preserving auth and retrying in ${delayMs}ms...`);
              this.statusMessage = 'Reconnecting WhatsApp session (403)...';
            }
            this.status = 'connecting';
            this.lastError = `Code 403: ${fullDetail}`;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(delayMs);
          } else if (statusCode === 405 || statusCode === DisconnectReason.badSession) {
            this.consecutive405++;
            const delayMs = Math.min(30000, 2000 * Math.pow(2, Math.max(0, this.consecutive405 - 1)));

            // Only wipe auth files if NOT yet paired; NEVER wipe an already-registered login on transient 405/500
            if (!isRegistered) {
              console.log(`[WhatsApp] Clearing unpaired auth files due to code ${statusCode} (attempt ${this.consecutive405}) and retrying in ${delayMs}ms...`);
              this.clearAuthFiles();
              this.pairingCode = null;
              this.statusMessage = `Resetting session (code ${statusCode}), retrying...`;
            } else {
              console.log(`[WhatsApp] Transient error (code ${statusCode}) on registered session; preserving auth and retrying in ${delayMs}ms...`);
              this.statusMessage = `Reconnecting session (code ${statusCode})...`;
            }

            this.status = 'connecting';
            this.lastError = `Code ${statusCode}${errMsg ? ': ' + errMsg : ''}`;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(delayMs);
          } else {
            this.consecutive405 = 0;
            this.consecutive403 = 0;
            this.status = 'disconnected';
            this.statusMessage = isRegistered ? 'Reconnecting to WhatsApp...' : 'Refreshing QR code...';
            this.lastError = statusCode ? `Disconnected (code ${statusCode})` : null;
            this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, reason: statusCode });
            this.scheduleReconnect(3000);
          }
        } else if (connection === 'open') {
          this.consecutive405 = 0;
          this.consecutive403 = 0;
          this.status = 'connected';
          this.statusMessage = 'Connected';
          this.lastError = null;
          this.qrDataUrl = null;
          this.rawQr = null;
          this.pairingCode = null;

          const userJid = sock.user?.id || '';
          const phone = userJid.split(':')[0] || userJid.split('@')[0];
          const name = sock.user?.name || phone;

          this.userInfo = { id: userJid, phone, name };
          this.recordHistory('open', 200, `Connected as ${phone}`);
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

  async requestPairingCode(phoneNumber) {
    const cleanPhone = String(phoneNumber || '').replace(/\D/g, '');
    if (cleanPhone.length < 10) {
      throw new Error('Please enter a valid phone number with country code (e.g. 919876543210).');
    }

    if (this.status === 'connected') {
      throw new Error('WhatsApp is already connected!');
    }

    if (!this.sock || this.sock.authState?.creds?.me?.id || this.sock.authState?.creds?.registered) {
      await this.resetSession();
      await new Promise(r => setTimeout(r, 2500));
    }

    if (!this.sock) {
      throw new Error('WhatsApp socket is still initializing. Please try again in a few seconds.');
    }

    const code = await this.sock.requestPairingCode(cleanPhone);
    // Format as XXXX-XXXX if 8 chars
    const formatted = code && code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    this.pairingCode = formatted;
    this.statusMessage = `Enter pairing code ${formatted} in WhatsApp`;
    this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage, pairingCode: formatted });
    return formatted;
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
    if (result?.key?.id && result?.message) {
      this.sentMessages.set(result.key.id, result.message);
      if (this.sentMessages.size > 50) {
        const oldestKey = this.sentMessages.keys().next().value;
        this.sentMessages.delete(oldestKey);
      }
    }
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
    this.consecutive405 = 0;
    this.cleanupSocket();
    this.clearAuthFiles();
    this.status = 'connecting';
    this.statusMessage = 'Generating fresh QR code...';
    this.lastError = null;
    this.userInfo = null;
    this.qrDataUrl = null;
    this.rawQr = null;
    this.pairingCode = null;
    this.groups = [];
    this.isInitializing = false;
    this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });
    await this.init();
  }

  async disconnect() {
    try {
      if (this.sock) {
        await this.sock.logout().catch(() => { });
      }
    } catch (e) {
      console.error('Error during logout:', e);
    } finally {
      this.consecutive405 = 0;
      this.cleanupSocket();
      this.clearAuthFiles();
      this.status = 'disconnected';
      this.statusMessage = 'Logged out. Generating new QR...';
      this.userInfo = null;
      this.qrDataUrl = null;
      this.rawQr = null;
      this.pairingCode = null;
      this.groups = [];
      this.emitEvent('status_change', { status: this.status, statusMessage: this.statusMessage });
      this.scheduleReconnect(1200);
    }
  }

  async waitUntilConnected(timeoutMs = 30000) {
    if (this.status === 'connected') return true;
    if (this.status === 'qr_ready') return false;

    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.status === 'connected') return true;
      if (this.status === 'qr_ready') return false;
      await new Promise(r => setTimeout(r, 1000));
    }
    return this.status === 'connected';
  }

  getStatus() {
    return {
      status: this.status,
      statusMessage: this.statusMessage,
      lastError: this.lastError,
      waVersion: this.waVersion,
      qrDataUrl: this.qrDataUrl,
      pairingCode: this.pairingCode,
      userInfo: this.userInfo,
      groupsCount: this.groups.length,
      connectionHistory: this.connectionHistory
    };
  }
}

module.exports = new WhatsAppService();
