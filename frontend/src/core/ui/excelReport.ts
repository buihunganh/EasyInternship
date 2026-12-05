import type { CellObject, SheetData } from 'write-excel-file/browser';
import { formatDate } from '../format';

type ReportValue = string | number | Date | null | undefined;
type ReportColumn = readonly [label: string, width: number, numberFormat?: string];

interface ReportSheet {
  name: string;
  title: string;
  context?: string;
  columns: readonly ReportColumn[];
  rows: ReadonlyArray<readonly ReportValue[]>;
}

export const excelFormats = {
  date: 'dd/mm/yyyy',
  dateTime: 'dd/mm/yyyy hh:mm',
  month: 'mm/yyyy',
  decimal: '#,##0.0#',
  percent: '0.0%',
};

// Excel stores dates without a timezone. Keep calendar dates as supplied and
// shift timestamps to Vietnam time before the writer converts them to serials.
export function excelDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const vietnamOffset = value.length === 10 ? 0 : 7 * 60 * 60 * 1000;
  return new Date(timestamp + vietnamOffset);
}

export function excelReportDate() {
  return excelDate(new Date().toISOString())!.toISOString().slice(0, 10);
}

const color = {
  ink: '#1C1F23',
  muted: '#5B6168',
  line: '#E3E0DA',
  accent: '#B93B1D',
  light: '#FFFFFF',
  stripe: '#F8F7F5',
};
const headerRow = 5;

function sheetData({ title, context, columns, rows }: ReportSheet, date: string): SheetData {
  const metadata = [
    `${rows.length.toLocaleString('vi-VN')} dòng`, `Xuất ngày ${date}`, 'Giờ Việt Nam (UTC+7)', context,
  ].filter(Boolean).join(' · ');
  const data: SheetData = [
    [],
    [null, {
      value: title, type: String, columnSpan: columns.length, height: 30,
      fontSize: 16, fontWeight: 'bold', textColor: color.ink, alignVertical: 'center',
      bottomBorderStyle: 'thin', bottomBorderColor: color.accent,
    }],
    [null, {
      value: metadata, type: String, columnSpan: columns.length, height: 30,
      textColor: color.muted, alignVertical: 'center', wrap: true,
    }],
    [],
    [null, ...columns.map(([value]): CellObject => ({
      value, type: String, height: 34, backgroundColor: color.ink, textColor: color.light,
      fontWeight: 'bold', alignVertical: 'center', wrap: true,
    }))],
  ];

  if (!rows.length) {
    data.push([null, {
      value: 'Không có dữ liệu', type: String, columnSpan: columns.length,
      height: 28, alignVertical: 'center', textColor: color.muted, backgroundColor: color.stripe,
    }]);
  }
  for (const [index, row] of rows.entries()) {
    const backgroundColor = index % 2 ? color.stripe : color.light;
    data.push([null, ...columns.map(([, , numberFormat], column): CellObject => {
      const value = row[column];
      const style: CellObject = { backgroundColor, textColor: color.ink, alignVertical: 'center' };
      if (value == null || value === '') return style;
      if (typeof value === 'number') {
        return { ...style, value, type: Number, format: numberFormat ?? '#,##0', align: 'right' };
      }
      if (value instanceof Date) {
        return { ...style, value, type: Date, format: numberFormat ?? excelFormats.date, align: 'right' };
      }
      return { ...style, value, type: String, wrap: true };
    })]);
  }
  return data;
}

export async function downloadExcelReport(filename: string, reports: readonly ReportSheet[]) {
  const [{ default: writeExcelFile }, { getCellAddress }] = await Promise.all([
    import('write-excel-file/browser'),
    import('write-excel-file/utility'),
  ]);
  const date = formatDate(new Date());
  const sheets = reports.map(report => ({
    sheet: report.name,
    data: sheetData(report, date),
    columns: [{ width: 2 }, ...report.columns.map(([, width]) => ({ width }))],
    showGridLines: false,
    stickyRowsCount: headerRow,
    stickyColumnsCount: 2,
    orientation: report.columns.length > 6 ? 'landscape' as const : undefined,
  }));
  const safeFilename = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 160).trim();
  await writeExcelFile(sheets, {
    fontFamily: 'Calibri',
    fontSize: 11,
    features: [{
      files: { transform: { 'xl/worksheets/sheet{id}.xml': {
        transform(xml, _options, { sheetIndex }) {
          const { columns, rows } = reports[sheetIndex];
          if (!rows.length) return xml;
          const first = getCellAddress(headerRow - 1, 1);
          const last = getCellAddress(headerRow + rows.length - 1, columns.length);
          // OOXML requires autoFilter before merged cells and print settings.
          return xml.replace('</sheetData>', `</sheetData><autoFilter ref="${first}:${last}"/>`);
        },
      } } },
    }],
  }).toFile(`${safeFilename}.xlsx`);
}
