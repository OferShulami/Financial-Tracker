/**
 * Made-up test data in the layout of real Isracard exports (checked against 13 anonymized
 * exports from 12/2025 to 12/2026, see scripts/anonymize_export.py):
 * title rows, then the section "עסקאות למועד חיוב" with its header row, a total row with the
 * label in the merchant column, then optionally "עסקאות בחיוב מחוץ למועד" with an extra column
 * "חיוב בחשבון הבנק" (abroad charges, sometimes charged in $), then text-only sections
 * ("עסקאות בחיוב עתידי", legal text). Dates are dd.mm.yy text. A fully discounted purchase has
 * a charge of 0. Refunds are negative.
 */
const LOCAL_HEADER = ['תאריך רכישה', 'שם בית עסק', 'סכום עסקה', 'מטבע עסקה', 'סכום חיוב', 'מטבע חיוב', "מס' שובר", 'פירוט נוסף'];
const ABROAD_HEADER = LOCAL_HEADER.concat(['חיוב בחשבון הבנק']);
const blank = () => ['', '', '', '', '', '', '', '', ''];

/** One export: on-cycle section, off-cycle (abroad, one in $), future and legal text. */
function isracardExport() {
  return { sheets: [{ name: 'פירוט עסקאות', rows: [
    blank(),
    ['פירוט עסקאות', '', 'נובמבר 2026', '', '', '', '', '', ''],
    blank(), blank(),
    ['כרטיס בדיקה - 0000', '', '', '', '', '', '', '₪ 1,170.40', ''],
    ['על שם בדיקה', '', '', '', '', '', '', 'לחיוב ב-02.12', ''],
    blank(), blank(),
    ['עסקאות למועד חיוב', '', '', '', '', '', '', '', ''],
    LOCAL_HEADER,
    ['03.11.26', 'שופרסל דיל', 312.4, '₪', 312.4, '₪', '111', ''],
    ['05.11.26', 'פז תחנת דלק', 250, '₪', 250, '₪', '112', ''],
    ['07.11.26', 'ספוטיפיי', 21.9, '₪', 21.9, '₪', '113', 'הוראת קבע'],
    ['08.11.26', 'מנוי בהטבה', 24.9, '₪', 0, '₪', '119', 'הנחה ₪24.90 '],   // fully discounted: skipped
    ['09.11.26', 'קפה נחת', 18, '₪', 18, '₪', '114', ''],
    ['09.11.26', 'קפה נחת', 18, '₪', 18, '₪', '115', ''],                    // same coffee twice, same day
    ['12.11.26', 'איקאה', 1200, '₪', 400, '₪', '118', 'תשלום 1 מתוך 3'],
    ['', 'סה"כ לחיוב החודש בכרטיס בש"ח', '', '', 1020.3, '₪', '', ''],      // total row: no date
    blank(), blank(),
    ['עסקאות בחיוב מחוץ למועד', '', '', '', '', '', '', '', ''],
    ABROAD_HEADER,
    ['04.11.26', 'AMAZON MKTPLACE', 112.35, '₪', 112.35, '₪', '201', 'אתר חו"ל', '04.11.26'],
    ['30.10.26', 'NETFLIX.COM', 58.1, '₪', 58.1, '₪', '202', 'אתר חו"ל', '02.11.26'],
    ['10.11.26', 'זארה', -149.9, '₪', -149.9, '₪', '203', 'אתר חו"ל', '10.11.26'],   // refund
    ['01.11.26', 'GITHUB', 10, '$', 10, '$', '204', 'בוצע בחו"ל', '03.11.26'],       // charged in dollars
    blank(),
    ['עסקאות בחיוב עתידי', '', '', '', '', '', '', '', ''],
    ['ביצעת 2 עסקאות בסך ₪100.00 שיחויבו בחודש דצמבר', '', '', '', '', '', '', '', ''],
    blank(),
    ['תנאים משפטיים\nהנתונים במסך זה אינם סופיים', '', '', '', '', '', '', '', '']
  ] }] };
}

/** The months used by the fake budget tabs (made-up rows already written by hand). */
function budgetTabs() {
  return {
    'בית': [
      { label: 'אוקטובר 2026', summary: 'סיכום', blocks: [
        { name: 'שוטף', rows: 3, filled: [['01/10/26', 'שכר דירה', 4000]] },
        { name: 'קניות שבועיות', rows: 3, filled: [['05/10/26', 'שופרסל', 280]] }] },
      { label: 'נובמבר 2026', summary: 'סיכום', blocks: [
        { name: 'שוטף', rows: 3, filled: [['01/11/26', 'שכר דירה', 4000]] },
        { name: 'קניות שבועיות', rows: 2, filled: [['03/11/26', 'שופרסל', 312.4], ['06/11/26', 'רמי לוי', 190]] }] }  // full block
    ],
    'עופר': [
      { label: 'נובמבר 2026', summary: 'סה"כ חודשי', blocks: [
        { name: 'בית', rows: 2, filled: [['', 'שכר דירה', 2000]] },
        { name: 'חובה', rows: 3 },
        { name: 'פנאי', rows: 1 }] }     // single-row block
    ],
    'שי': [
      { label: 'נובמבר 2026', summary: 'סה"כ חודשי', blocks: [
        { name: 'בית', rows: 2 },
        { name: 'מנויים', rows: 3 },
        { name: 'דלק', rows: 3 },
        { name: 'הוצאות כלליות', rows: 4 }] }
    ]
  };
}

/** Learned merchants, like the migrated mapping. */
const MAPPING = [
  ['שופרסל דיל', 'בית', 'שופרסל', 'קניות שבועיות'],
  ['פז תחנת דלק', 'שי', 'פז', 'דלק'],
  ['ספוטיפיי', 'שי', 'ספוטיפיי', 'מנויים'],
  ['ספוטיפיי', 'עופר', 'ספוטיפיי', 'פנאי'],
  ['NETFLIX.COM', 'בית', 'נטפליקס', 'שוטף|קניות שבועיות']
];

module.exports = { isracardExport, budgetTabs, MAPPING, LOCAL_HEADER, ABROAD_HEADER };
