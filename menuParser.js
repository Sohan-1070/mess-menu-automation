const xlsx = require('xlsx');
const { extractTextFromPdf, parseMenuFromText } = require('./pdfParser');

const daysList = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const daysPrefixMap = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday'
};

const daysMap = {
  sunday: 'Sunday', sun: 'Sunday',
  monday: 'Monday', mon: 'Monday',
  tuesday: 'Tuesday', tue: 'Tuesday',
  wednesday: 'Wednesday', wed: 'Wednesday',
  thursday: 'Thursday', thu: 'Thursday',
  friday: 'Friday', fri: 'Friday',
  saturday: 'Saturday', sat: 'Saturday'
};

const monthsList = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
];

function getIstNow() {
  const nowStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' });
  return new Date(nowStr);
}

/**
 * Filters a dish line like "Onion Dosa (15), Masala Dosa (1, 29) - 2 Pcs Std Size"
 * for a specific date number (e.g. 1, 15, or 29) within blockDates ([1, 15, 29]).
 */
function filterCellForDate(cellText, targetDateNum, blockDates) {
  if (!cellText) return '';
  if (!targetDateNum || !Array.isArray(blockDates) || blockDates.length <= 1) {
    return cellText.trim();
  }

  // Split by comma outside parentheses
  const segments = cellText
    .split(/,(?![^(]*\))/)
    .map(s => s.trim())
    .filter(Boolean);

  // Extract pure-numeric parenthetical date tags (e.g. "(15)", "(1, 29)", "(2, 30)")
  // Ignore parens with letters like "(200 ml)", "(8 Pcs)", "(Non-Veg)", "(1 small cup)"
  const parsedSegments = segments.map(seg => {
    const pureNumMatches = [...seg.matchAll(/\(([0-9,\s&]+)\)/g)];
    const dates = [];
    for (const m of pureNumMatches) {
      const nums = m[1].match(/\d{1,2}/g) || [];
      for (const n of nums) {
        const val = parseInt(n, 10);
        if (val >= 1 && val <= 31) dates.push(val);
      }
    }
    return { seg, dates };
  });

  // Only treat pure-numeric parens as date selectors if at least one segment's numbers match blockDates
  const hasRelevantDateTag = parsedSegments.some(ps =>
    ps.dates.some(d => blockDates.includes(d))
  );

  if (!hasRelevantDateTag) {
    return cellText.trim();
  }

  const kept = [];
  for (const ps of parsedSegments) {
    if (ps.dates.length === 0) {
      // No date restriction on this item; always keep
      kept.push(ps.seg);
    } else if (ps.dates.includes(targetDateNum)) {
      // Applies to this specific date! Strip the date tag "(1, 29)" cleanly
      const cleaned = ps.seg
        .replace(/\s*\([0-9,\s&]+\)/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+-\s+/, ' - ')
        .trim();
      if (cleaned) kept.push(cleaned);
    }
  }

  return kept.join(', ');
}

function parseSpreadsheet(filePath) {
  const workbook = xlsx.readFile(filePath);

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Spreadsheet has no sheets!');
  }

  const variants = {};
  let firstValidKey = null;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const grid = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    if (!grid || grid.length === 0) continue;

    // Orientation B: Meals across Columns, Days down Rows (handles stacked sections too!)
    const sections = parseDaysAsRowsSections(grid, filePath, sheetName);
    if (sections && sections.length > 0) {
      for (const sec of sections) {
        if (countValidDays(sec.weekly) >= 3) {
          variants[sec.label] = {
            weekly: sec.weekly,
            specialDates: sec.specialDates,
            _servingTimes: sec._servingTimes
          };
          if (!firstValidKey) firstValidKey = sec.label;
          console.log(`[Parser] Parsed "${sec.label}" from sheet "${sheetName}" (${Object.keys(sec.specialDates).length} dated entries).`);
        }
      }
      continue;
    }

    // Fallback Orientation A: Days across Columns, Meals down Rows
    const resultA = parseDaysAsColumns(grid);
    if (resultA && countValidDays(resultA) >= 3) {
      const label = sheetName || 'Mess Menu';
      variants[label] = resultA;
      if (!firstValidKey) firstValidKey = label;
      console.log(`[Parser] Parsed "${label}" from sheet "${sheetName}" using Days-as-Columns orientation.`);
    }
  }

  if (!firstValidKey) {
    throw new Error('Could not identify mess schedule structure in the spreadsheet. Please ensure the file contains days (Monday - Sunday) and meals (Breakfast, Lunch, Snacks, Dinner).');
  }

  // Prefer "Veg & Non-Veg" as default active variant if present
  const preferredKey = Object.keys(variants).find(k => /veg\s*&\s*non/i.test(k)) || firstValidKey;
  const primary = variants[preferredKey];

  return {
    weekly: primary.weekly,
    specialDates: primary.specialDates || {},
    variants,
    activeVariant: preferredKey,
    _servingTimes: primary._servingTimes || {}
  };
}

// Orientation A: Days in column headers (MONDAY | TUESDAY | WEDNESDAY ...), Meals down Rows
function parseDaysAsColumns(grid) {
  let dayRowIdx = -1;
  const dayColMap = {};

  for (let r = 0; r < Math.min(grid.length, 15); r++) {
    const row = grid[r] || [];
    let matchCount = 0;
    const tempMap = {};

    row.forEach((cell, c) => {
      const val = String(cell || '').trim().toLowerCase().replace(/[^a-z]/g, '');
      for (const [prefix, fullDay] of Object.entries(daysPrefixMap)) {
        if (val.startsWith(prefix) || val === prefix) {
          tempMap[c] = fullDay;
          matchCount++;
          break;
        }
      }
    });

    if (matchCount >= 3) {
      dayRowIdx = r;
      Object.assign(dayColMap, tempMap);
      break;
    }
  }

  if (dayRowIdx === -1) return null;

  const weekly = initEmptyWeekly();
  const _servingTimes = {};
  let currentMealKey = null;

  for (let r = dayRowIdx + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    const rowHeader = row.slice(0, 4).map(c => String(c || '').toLowerCase().trim()).join(' ');

    if (rowHeader.includes('break') || rowHeader.includes('bfast') || rowHeader.includes('morning') || rowHeader.includes('tiffin')) {
      currentMealKey = 'breakfast';
    } else if (rowHeader.includes('lunch') || rowHeader.includes('afternoon')) {
      currentMealKey = 'lunch';
    } else if (rowHeader.includes('snack') || rowHeader.includes('tea') || rowHeader.includes('hi-tea') || rowHeader.includes('refreshment')) {
      currentMealKey = 'snacks';
    } else if (rowHeader.includes('dinner') || rowHeader.includes('night') || rowHeader.includes('supper')) {
      currentMealKey = 'dinner';
    }

    if (currentMealKey) {
      for (let c = 0; c < Math.min(row.length, 4); c++) {
        const cellStr = String(row[c] || '').trim();
        if (/\d{1,2}[:.]\d{2}\s*(?:am|pm)?\s*[-–—to]+\s*\d{1,2}[:.]\d{2}\s*(?:am|pm)?/i.test(cellStr)) {
          _servingTimes[currentMealKey] = cellStr;
          break;
        }
      }

      Object.keys(dayColMap).forEach(colIdx => {
        const day = dayColMap[colIdx];
        const cellVal = String(row[colIdx] || '').trim().replace(/\r\n/g, ', ').replace(/\n/g, ', ');
        if (cellVal && cellVal.length > 1 && cellVal !== 'null' && cellVal !== 'undefined' && cellVal !== '-' && cellVal !== '--') {
          weekly[day][currentMealKey] = weekly[day][currentMealKey]
            ? `${weekly[day][currentMealKey]}, ${cellVal}`
            : cellVal;
        }
      });
    }
  }

  return {
    weekly,
    specialDates: {},
    _servingTimes
  };
}

function detectMealHeaderRow(row) {
  let matchCount = 0;
  const map = {};
  (row || []).forEach((cell, c) => {
    const val = String(cell || '').trim().toLowerCase();
    if (val.includes('break') || val.includes('bfast') || val.includes('morning') || val.includes('tiffin')) {
      map[c] = 'breakfast';
      matchCount++;
    } else if (val.includes('lunch') || val.includes('afternoon')) {
      map[c] = 'lunch';
      matchCount++;
    } else if (val.includes('snack') || val.includes('tea') || val.includes('hi-tea') || val.includes('refreshment')) {
      map[c] = 'snacks';
      matchCount++;
    } else if (val.includes('dinner') || val.includes('night') || val.includes('supper')) {
      map[c] = 'dinner';
      matchCount++;
    }
  });
  return matchCount >= 2 ? map : null;
}

function detectSectionLabel(titleRowsText, sheetName) {
  const txt = `${titleRowsText} ${sheetName}`.toLowerCase();
  if (txt.includes('special')) return 'Special';
  if (txt.includes('veg & non-veg') || txt.includes('veg and non-veg') || txt.includes('non-veg')) return 'Veg & Non-Veg';
  if (txt.includes('veg mess')) return 'Veg';
  return sheetName || 'Mess Menu';
}

// Orientation B: Supports multiple stacked sections (e.g. CSV with Veg & Non-Veg + Special) and stops at Instructions
function parseDaysAsRowsSections(grid, filePath = '', sheetName = '') {
  const headerPositions = [];
  for (let r = 0; r < grid.length; r++) {
    const mealColMap = detectMealHeaderRow(grid[r]);
    if (mealColMap) {
      headerPositions.push({ rowIdx: r, mealColMap });
    }
  }

  if (headerPositions.length === 0) return null;

  function parseDay(str) {
    const m = String(str || '').toLowerCase().match(/\b(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/);
    return m ? daysMap[m[1]] : null;
  }

  function parseDates(str) {
    const res = [];
    const matches = String(str || '').match(/\b\d{1,2}\b/g);
    if (matches) {
      for (const x of matches) {
        const n = parseInt(x, 10);
        if (n >= 1 && n <= 31) res.push(n);
      }
    }
    return res;
  }

  const istNow = getIstNow();
  const sections = [];

  for (let sIdx = 0; sIdx < headerPositions.length; sIdx++) {
    const { rowIdx: mealRowIdx, mealColMap } = headerPositions[sIdx];
    const nextHeaderRowIdx = sIdx + 1 < headerPositions.length ? headerPositions[sIdx + 1].rowIdx : grid.length;

    // Inspect up to 4 rows above this header for month, year, and variant title
    const contextRows = grid.slice(Math.max(0, mealRowIdx - 4), mealRowIdx);
    const contextText = contextRows.map(r => (r || []).join(' ')).join(' ');
    const searchStr = `${contextText} ${filePath}`.toLowerCase();

    let detectedMonth = istNow.getMonth();
    let detectedYear = istNow.getFullYear();
    for (let m = 0; m < monthsList.length; m++) {
      if (searchStr.includes(monthsList[m])) {
        detectedMonth = m;
        break;
      }
    }
    const yearMatch = searchStr.match(/202[4-9]/);
    if (yearMatch) {
      detectedYear = parseInt(yearMatch[0], 10);
    }

    const label = detectSectionLabel(contextText, sheetName);

    const blocks = [];
    let currentBlock = null;

    for (let r = mealRowIdx + 1; r < nextHeaderRowIdx; r++) {
      const row = grid[r] || [];
      const rowJoined = row.slice(0, 3).map(c => String(c || '').trim()).join(' ').toLowerCase();

      // Stop current block immediately if we hit Service Instructions or a new section title
      if (
        rowJoined.includes('mess service instructions') ||
        rowJoined.includes('service instructions') ||
        rowJoined.includes('mess menu for the month') ||
        /^instructions\b/.test(rowJoined)
      ) {
        if (currentBlock) {
          blocks.push(currentBlock);
          currentBlock = null;
        }
        break;
      }

      // Check first 2 columns for a Day keyword
      let dayFound = null;
      let dayCellVal = '';
      for (let c = 0; c < Math.min(row.length, 2); c++) {
        const d = parseDay(row[c]);
        if (d) {
          dayFound = d;
          dayCellVal = row[c];
          break;
        }
      }

      if (dayFound) {
        if (currentBlock) blocks.push(currentBlock);
        currentBlock = {
          day: dayFound,
          dates: parseDates(dayCellVal),
          meals: { breakfast: [], lunch: [], snacks: [], dinner: [] }
        };
      }

      if (currentBlock) {
        for (const [colIdx, mealKey] of Object.entries(mealColMap)) {
          const val = String(row[colIdx] || '').trim();
          if (val && val !== 'null' && val !== 'undefined' && val !== '-' && val !== '--') {
            if (/\d{1,2}[:.]\d{2}\s*(?:am|pm)?\s*[-–—to]+\s*\d{1,2}[:.]\d{2}\s*(?:am|pm)?/i.test(val)) {
              currentBlock._servingTimes = currentBlock._servingTimes || {};
              currentBlock._servingTimes[mealKey] = val;
            } else {
              currentBlock.meals[mealKey].push(val);
            }
          }
        }
      }
    }
    if (currentBlock) blocks.push(currentBlock);

    if (blocks.length === 0) continue;

    const weekly = initEmptyWeekly();
    const specialDates = {};
    const _servingTimes = {};
    const todayDateNum = istNow.getDate();

    blocks.forEach(b => {
      if (b._servingTimes) {
        Object.assign(_servingTimes, b._servingTimes);
      }

      // Helper to build resolved meal strings for a specific dateNum (or unfiltered if null)
      const buildMealsForDate = (targetDateNum) => ({
        breakfast: b.meals.breakfast.map(item => filterCellForDate(item, targetDateNum, b.dates)).filter(Boolean).join(', '),
        lunch: b.meals.lunch.map(item => filterCellForDate(item, targetDateNum, b.dates)).filter(Boolean).join(', '),
        snacks: b.meals.snacks.map(item => filterCellForDate(item, targetDateNum, b.dates)).filter(Boolean).join(', '),
        dinner: b.meals.dinner.map(item => filterCellForDate(item, targetDateNum, b.dates)).filter(Boolean).join(', ')
      });

      // Map each exact calendar date (e.g. 2026-12-01, 2026-12-15, 2026-12-29)
      b.dates.forEach(d => {
        const mm = String(detectedMonth + 1).padStart(2, '0');
        const dd = String(d).padStart(2, '0');
        const iso = `${detectedYear}-${mm}-${dd}`;
        specialDates[iso] = buildMealsForDate(d);
      });

      // Populate weekly fallback using today's date if inside this block, else first block for that weekday
      if (b.dates.includes(todayDateNum) || !weekly[b.day].lunch) {
        weekly[b.day] = buildMealsForDate(b.dates.includes(todayDateNum) ? todayDateNum : (b.dates[0] || null));
      }
    });

    sections.push({
      label,
      weekly,
      specialDates,
      _servingTimes
    });
  }

  return sections.length > 0 ? sections : null;
}

function initEmptyWeekly() {
  const weekly = {};
  daysList.forEach(d => {
    weekly[d] = { breakfast: '', lunch: '', snacks: '', dinner: '' };
  });
  return weekly;
}

function countValidDays(weeklyOrResult) {
  if (!weeklyOrResult) return 0;
  const weekly = weeklyOrResult.weekly || weeklyOrResult;
  let count = 0;
  if (!weekly || typeof weekly !== 'object') return 0;
  Object.keys(weekly).forEach(d => {
    if (d.startsWith('_')) return;
    const dayMeals = weekly[d];
    if (dayMeals && (dayMeals.breakfast || dayMeals.lunch || dayMeals.snacks || dayMeals.dinner)) {
      count++;
    }
  });
  return count;
}

async function parseAnyMenuFile(filePath, originalFilename) {
  const ext = (originalFilename || filePath).substring((originalFilename || filePath).lastIndexOf('.')).toLowerCase();

  if (ext === '.pdf') {
    const extractedText = await extractTextFromPdf(filePath);
    if (!extractedText || extractedText.trim().length === 0) {
      throw new Error('Could not extract text from this PDF. Please ensure it is a digital text PDF (not a flat image or scanned photo).');
    }
    const parsed = parseMenuFromText(extractedText);
    if (!parsed || countValidDays(parsed) === 0) {
      throw new Error('Could not automatically identify meal tables in the PDF. Please ensure the PDF contains text headings or use an Excel file.');
    }
    return parsed;
  } else if (['.xlsx', '.xls', '.csv'].includes(ext)) {
    return parseSpreadsheet(filePath);
  } else {
    throw new Error(`Unsupported file type: ${ext}. Please upload a .pdf, .xlsx, .xls, or .csv file.`);
  }
}

module.exports = {
  parseAnyMenuFile,
  countValidDays,
  filterCellForDate
};
