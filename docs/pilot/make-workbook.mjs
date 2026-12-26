// Makes compare.xlsx, in which a pilot company compares our numbers with those of its old program:
//   node docs/pilot/make-workbook.mjs
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const book = new ExcelJS.Workbook();
const FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7D6' } };
const HEAD = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E5F' } };
const BAD = { type: 'expression', priority: 1, style: { fill: { type: 'pattern', bgColor: { argb: 'FFF9C9C9' } } } };
const MONEY = '#,##,##0.00;[Red]-#,##,##0.00';
const edge = { style: 'thin', color: { argb: 'FFD5D5D5' } };
const letter = (n) => book.getWorksheet('Start').getColumn(n).letter;

function sheet(name, widths, title, help) {
  const ws = book.addWorksheet(name, { pageSetup: { orientation: 'landscape', fitToPage: true, fitToHeight: 0, paperSize: 9 } });
  ws.columns = widths.map((width) => ({ width }));
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { bold: true, size: 14 };
  help.forEach((line, i) => (ws.getCell(`A${i + 2}`).value = line));
  return ws;
}
function heads(ws, row, titles) {
  titles.forEach((title, i) => {
    if (!title) return;
    const cell = ws.getCell(row, i + 1);
    cell.value = title;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEAD;
    cell.alignment = { wrapText: true, vertical: 'middle' };
  });
  ws.getRow(row).height = 66;
  ws.views = [{ state: 'frozen', ySplit: row }];
}
const yours = (cell, format) => {
  cell.fill = FILL;
  cell.border = { top: edge, bottom: edge, left: edge, right: edge };
  if (format) cell.numFmt = format;
};

// Start ---------------------------------------------------------------------------------------------------
const start = sheet('Start', [44, 22, 60], 'Compare the two programs · दोनों प्रोग्राम की तुलना', []);
const facts = [['Company · कंपनी', null], ['First day · पहला दिन', null, 'dd/mm/yyyy']];
facts.forEach(([label, value, format], i) => {
  start.getCell(3 + i, 1).value = label;
  start.getCell(3 + i, 2).value = value;
  yours(start.getCell(3 + i, 2), format);
});
heads(start, 6, ['What is compared · क्या मिलाते हैं', 'Differences · अंतर', 'Where to fill in · कहाँ भरें']);
start.views = [];
const TEXT = [
  'Yellow cells are for you. The others work by themselves. · पीले खाने आप भरें। बाकी अपने आप भरते हैं।',
  'Day 1: fill in Accounts, Stock and both dues. Everything must be 0 before anyone goes on. · पहला दिन: Accounts, Stock और दोनों Dues भरें। सब 0 होने पर ही आगे बढ़ें।',
  'Each evening: one line in Every day. · हर शाम: Every day में एक लाइन।',
  'Each Saturday and on the last day: save a copy of this file, then paste the lists again. · हर शनिवार और आखिरी दिन: फ़ाइल की कॉपी रखें, फिर सूचियाँ दोबारा डालें।',
  'A difference that nobody can explain: stop, and call us. · जो अंतर समझ न आए: रुकें और हमें फ़ोन करें।',
];
TEXT.forEach((text, i) => {
  const at = 15 + i;
  start.mergeCells(at, 1, at, 3);
  start.getCell(at, 1).value = text;
  start.getCell(at, 1).alignment = { wrapText: true, vertical: 'top' };
  start.getRow(at).height = 32;
});

// Every day -----------------------------------------------------------------------------------------------
const PAIRS = [
  ['Invoices, number', 'बिलों की संख्या', '0'], ['Sales with GST', 'GST सहित बिक्री', MONEY], ['Money received', 'मिला पैसा', MONEY], ['Money paid', 'दिया पैसा', MONEY], ['Cash in hand', 'हाथ में नकद', MONEY],
];
const daily = sheet('Every day', [13, ...PAIRS.flatMap(() => [13, 13, 12]), 34], 'Every evening · हर शाम', ['Copy the total of the day from both programs. · दोनों प्रोग्राम से दिन का कुल लिखें।']);
heads(daily, 4, ['Date · तारीख', ...PAIRS.flatMap(([en, hi]) => [`${en}: new · ${hi}: नया`, `Old · पुराना`, 'Difference · अंतर']), 'Why · क्यों']);
const DAYS = [5, 35];
for (let row = DAYS[0]; row <= DAYS[1]; row++) {
  daily.getCell(row, 1).value = { formula: `IF(Start!$B$4="","",Start!$B$4+${row - DAYS[0]})`, result: '' };
  daily.getCell(row, 1).numFmt = 'dd/mm/yyyy';
  PAIRS.forEach(([, , format], i) => {
    const at = 2 + i * 3;
    yours(daily.getCell(row, at), format);
    yours(daily.getCell(row, at + 1), format);
    const [a, b] = [letter(at), letter(at + 1)];
    daily.getCell(row, at + 2).value = { formula: `IF(AND(${a}${row}="",${b}${row}=""),"",ROUND(N(${a}${row})-N(${b}${row}),2))`, result: '' };
    daily.getCell(row, at + 2).numFmt = format;
  });
  yours(daily.getCell(row, 17));
}
const gaps = PAIRS.map((_, i) => letter(4 + i * 3));
for (const column of gaps) {
  daily.addConditionalFormatting({ ref: `${column}${DAYS[0]}:${column}${DAYS[1]}`, rules: [{ ...BAD, formulae: [`AND(ISNUMBER(${column}${DAYS[0]}),${column}${DAYS[0]}<>0)`] }] });
}

// Lists ---------------------------------------------------------------------------------------------------
/**
 * On the left our export, pasted with its titles; on the right the old list. `ours` is a formula for our amount of a row.
 * Names are compared with =, not with SUMIF, in which * and ? in a name would mean something.
 */
function list({ name, title, rows, exported, widths, old, sums, help }) {
  const n = exported.length;
  const oldAt = n + 2;
  const nameAt = oldAt + old.length;
  const outAt = nameAt + 2;
  const first = 6;
  const last = first + rows - 1;
  const ws = sheet(name, [...widths, 3, 34, ...old.slice(1).map(() => 16), 30, 3, ...sums.flatMap(() => [16, 14]), 20], title, help);
  heads(ws, first - 1, [...exported, null, ...old, 'Our name, if it is another · हमारा नाम, अगर अलग हो', null, ...sums.flatMap((s) => [`Old: ${s.label}`, `Difference · अंतर`]), 'Only in the old one · सिर्फ़ पुराने में']);
  const [A, G, K] = [letter(1), letter(oldAt), letter(nameAt)];
  const span = (c) => `${c}$${first}:${c}$${last}`;
  for (let row = first; row <= last; row++) {
    for (let c = 1; c <= n; c++) yours(ws.getCell(row, c), c === 1 ? undefined : exported[c - 1] === 'Phone' || exported[c - 1] === 'Unit' ? undefined : MONEY);
    for (let c = 0; c < old.length; c++) yours(ws.getCell(row, oldAt + c), c ? MONEY : undefined);
    yours(ws.getCell(row, nameAt));
    sums.forEach((sum, i) => {
      const at = outAt + i * 2;
      // An old row counts under our name when one is given, and under its own when not.
      const mine = `(((${span(K)}="")*(${span(G)}=$${A}${row})+(${span(K)}=$${A}${row}))>0)`;
      ws.getCell(row, at).value = { formula: `IF($${A}${row}="","",${sum.old.map(([sign, c]) => `${sign}SUMPRODUCT(--${mine},${span(letter(oldAt + c))})`).join('')})`, result: '' };
      ws.getCell(row, at + 1).value = { formula: `IF($${A}${row}="","",ROUND(${sum.ours(row)}-${letter(at)}${row},2))`, result: '' };
      ws.getCell(row, at).numFmt = MONEY;
      ws.getCell(row, at + 1).numFmt = MONEY;
    });
    const over = letter(outAt + sums.length * 2);
    const any = sums.flatMap((s) => s.old.map(([, c]) => `ABS(N(${letter(oldAt + c)}${row}))`)).join('+');
    ws.getCell(`${over}${row}`).value = { formula: `IF(${G}${row}="","",IF(AND(COUNTIF(${span(A)},"*")>0,SUMPRODUCT(--(${span(A)}=IF(${K}${row}="",${G}${row},${K}${row})))=0,${any}>0),"missing · नहीं मिला",""))`, result: '' };
  }
  const over = letter(outAt + sums.length * 2);
  const diffs = sums.map((_, i) => letter(outAt + i * 2 + 1));
  for (const column of diffs) ws.addConditionalFormatting({ ref: `${column}${first}:${column}${last}`, rules: [{ ...BAD, formulae: [`AND(ISNUMBER(${column}${first}),${column}${first}<>0)`] }] });
  ws.addConditionalFormatting({ ref: `${over}${first}:${over}${last}`, rules: [{ ...BAD, formulae: [`LEN(${over}${first})>0`] }] });
  const q = (c) => `'${name}'!${c}${first}:${c}${last}`;
  const count = [...diffs.map((c) => `SUMPRODUCT(--ISNUMBER(${q(c)}),--(${q(c)}<>0),--(${q(c)}<>""))`), `SUMPRODUCT(--(LEN(${q(over)})>0))`].join('+');
  return `IF(OR('${name}'!${A}${first}="",'${name}'!${G}${first}=""),"not yet · बाकी",${count})`;
}
const PASTE = 'Paste the file from the new program at A5, with its titles, and the list of the old one on the right. Numbers must be numbers, without Dr or Cr. · नए प्रोग्राम की फ़ाइल A5 पर शीर्षक सहित डालें, पुराने की सूची दाईं ओर। संख्याओं में Dr/Cr न हो।';

const results = [
  ['Every day · हर दिन', `SUMPRODUCT(${gaps.map((c) => `--ISNUMBER('Every day'!${c}${DAYS[0]}:${c}${DAYS[1]}),--('Every day'!${c}${DAYS[0]}:${c}${DAYS[1]}<>0)`).map((x) => x).join(')+SUMPRODUCT(')})`, 'Each evening · हर शाम'],
  ['Accounts · खाते', list({
    name: 'Accounts', title: 'Trial balance · ट्रायल बैलेंस', rows: 300, exported: ['Account', 'Opening', 'Debit', 'Credit', 'Closing'], widths: [34, 15, 15, 15, 16],
    old: ['Ledger or group · लेजर या ग्रुप', 'Closing debit · डेबिट', 'Closing credit · क्रेडिट'], sums: [{ label: 'closing · पुराना', old: [['', 1], ['-', 2]], ours: (row) => `N(E${row})` }],
    help: [PASTE, 'Several old ledgers may go to one of our accounts, for example all customers to Trade receivables: write our name beside each. · कई पुराने लेजर हमारे एक खाते में जा सकते हैं: हर एक के आगे हमारा नाम लिखें।'],
  }), 'Trial balance → Excel'],
  ['Stock · स्टॉक', list({
    name: 'Stock', title: 'Stock · स्टॉक', rows: 1500, exported: ['Item', 'Quantity', 'Unit', 'Average cost', 'Value'], widths: [34, 13, 9, 14, 16],
    old: ['Item · आइटम', 'Quantity · मात्रा', 'Value · मूल्य'],
    sums: [{ label: 'quantity · मात्रा', old: [['', 1]], ours: (row) => `N(B${row})` }, { label: 'value · मूल्य', old: [['', 2]], ours: (row) => `N(E${row})` }],
    help: [PASTE, 'Values may differ a little if the old program works out cost in another way (FIFO, or by date). Quantities may not. · लागत का तरीका अलग हो तो मूल्य में थोड़ा अंतर हो सकता है, मात्रा में नहीं।'],
  }), 'Reports → Stock value → Excel'],
  ...[['Customer dues', 'Customer dues · ग्राहकों का बकाया'], ['Supplier dues', 'Supplier dues · सप्लायरों का बकाया']].map(([name, title]) => [title, list({
    name, title, rows: 1000, exported: ['Name', 'Phone', 'Not due', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days', 'Total', 'Advance'], widths: [32, 14, 12, 12, 12, 12, 12, 14, 12],
    old: ['Name · नाम', 'Balance due · बकाया'], sums: [{ label: 'due · बकाया', old: [['', 1]], ours: (row) => `N(H${row})-N(I${row})` }], help: [PASTE, 'An advance is a minus in the old list. · पुरानी सूची में एडवांस को माइनस लिखें।'],
  }), `${name} → Excel`]),
];
results.forEach(([label, formula, where], i) => {
  const row = 7 + i;
  start.getCell(row, 1).value = label;
  start.getCell(row, 2).value = { formula, result: '' };
  start.getCell(row, 2).font = { bold: true };
  start.getCell(row, 2).alignment = { horizontal: 'left' };
  start.getCell(row, 3).value = where;
});
start.addConditionalFormatting({ ref: 'B7:B11', rules: [
  { ...BAD, formulae: ['AND(ISNUMBER(B7),B7>0)'] },
  { type: 'expression', priority: 2, formulae: ['AND(ISNUMBER(B7),B7=0)'], style: { fill: { type: 'pattern', bgColor: { argb: 'FFCDEBD0' } } } },
] });

// Problems and time ---------------------------------------------------------------------------------------
const problems = sheet('Problems', [13, 20, 26, 60, 16, 14], 'Problems and wishes · दिक्कतें और सुझाव', ['Everything that stopped someone, even a small thing. · जिसने भी काम रोका, छोटी बात भी।']);
heads(problems, 4, ['Date · तारीख', 'Who · कौन', 'Page · पेज', 'What happened · क्या हुआ', 'Called us? · फ़ोन किया?', 'Solved · ठीक हुआ']);
for (let row = 5; row <= 104; row++) for (let c = 1; c <= 6; c++) yours(problems.getCell(row, c), c === 1 || c === 6 ? 'dd/mm/yyyy' : undefined);
const time = sheet('Time', [13, 24, 22, 22], 'Time for an invoice with 5 lines · 5 लाइन के बिल का समय', ['Measure once a week for each person, from “New invoice” to “Saved”. · हफ़्ते में एक बार हर व्यक्ति का समय नापें।']);
heads(time, 4, ['Date · तारीख', 'Who · कौन', 'New program, seconds · नया, सेकंड', 'Old program, seconds · पुराना, सेकंड']);
for (let row = 5; row <= 44; row++) for (let c = 1; c <= 4; c++) yours(time.getCell(row, c), c === 1 ? 'dd/mm/yyyy' : c > 2 ? '0' : undefined);

book.calcProperties.fullCalcOnLoad = true;
await book.xlsx.writeFile(fileURLToPath(new URL('compare.xlsx', import.meta.url)));
