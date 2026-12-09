import { useMemo } from 'react'
import { useFilePreviewT } from '../host'
import { parseDelimited } from './csvParser'

/** 与桌面 `FileCsvViewer` 同一口径：手机端没有编辑器，表格/源码两个视图就够。 */
const MAX_TABLE_ROWS = 500

type KeyedCell = { key: string; value: string }
type KeyedRow = { key: string; cells: KeyedCell[] }

/**
 * 行/列 key 由「位置 + 内容」拼出来：CSV 没有稳定 id，但内容相同的相邻单元格在
 * 同一列里重复出现时，位置参与 key 才不会让 React 误复用节点。
 */
function keyRows(rows: string[][]): KeyedRow[] {
  return rows.map((cells, rowIndex) => ({
    key: `${rowIndex}:${cells.length}`,
    cells: cells.map((value, cellIndex) => ({ key: `${cellIndex}:${value}`, value })),
  }))
}

export function CsvView({ text, path }: { text: string; path: string }) {
  const t = useFilePreviewT()
  const delimiter: ',' | '\t' = path.toLowerCase().endsWith('.tsv') ? '\t' : ','
  const rows = useMemo(() => parseDelimited(text, delimiter), [delimiter, text])
  const truncated = rows.length > MAX_TABLE_ROWS
  const visibleRows = useMemo(() => keyRows(truncated ? rows.slice(0, MAX_TABLE_ROWS) : rows), [rows, truncated])
  const [headerRow, ...bodyRows] = visibleRows
  const columnCount = useMemo(() => visibleRows.reduce((max, row) => Math.max(max, row.cells.length), 0), [visibleRows])

  return (
    <div className="fpv-csv">
      <div className="fpv-note">{t('filePreview.csvRows', { count: rows.length, columns: columnCount })}</div>
      {truncated ? <div className="fpv-note">{t('filePreview.truncatedHint')}</div> : null}
      <div className="fpv-csv-scroll">
        <table className="fpv-csv-table">
          {headerRow ? (
            <thead>
              <tr>
                {headerRow.cells.map((cell) => (
                  <th key={cell.key}>{cell.value}</th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {bodyRows.map((row) => (
              <tr key={row.key}>
                {row.cells.map((cell) => (
                  <td key={cell.key}>{cell.value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
