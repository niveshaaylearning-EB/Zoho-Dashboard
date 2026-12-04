import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "../../lib/utils"

// "1–15 of 677 · Rows 15 · Page 1 of 46 < >" in one quiet line under a table.
const BTN = "inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"

const Pagination = ({ className, currentPage, totalPages, onPageChange, totalItems, itemsPerPage, pageSizeOptions, onPageSizeChange, ...props }) => {
    const from = totalItems > 0 ? (currentPage - 1) * itemsPerPage + 1 : 0
    const to = Math.min(currentPage * itemsPerPage, totalItems)
    return (
        <div className={cn("flex items-center justify-between gap-3 px-3 py-2 text-xs text-slate-500 dark:text-slate-400", className)} {...props}>
            <span className="tabular-nums">
                {totalItems > 0 ? <>{from}–{to} of {Number(totalItems).toLocaleString('en-IN')}</> : "Nothing to show"}
            </span>
            <span className="inline-flex items-center gap-4">
                {pageSizeOptions && onPageSizeChange && (
                    <label className="inline-flex items-center gap-1.5">
                        <span className="hidden sm:inline">Rows</span>
                        <select value={itemsPerPage} onChange={(e) => onPageSizeChange(Number(e.target.value))} aria-label="Rows per page"
                            className="h-7 rounded-md border border-slate-200 bg-white px-1.5 text-xs text-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                            {pageSizeOptions.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                    </label>
                )}
                {totalPages > 1 && (
                    <span className="inline-flex items-center gap-2">
                        <span className="tabular-nums">Page {currentPage} of {totalPages}</span>
                        <button type="button" className={BTN} onClick={() => onPageChange(currentPage - 1)} disabled={currentPage <= 1} aria-label="Previous page">
                            <ChevronLeft className="h-4 w-4" />
                        </button>
                        <button type="button" className={BTN} onClick={() => onPageChange(currentPage + 1)} disabled={currentPage >= totalPages} aria-label="Next page">
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    </span>
                )}
            </span>
        </div>
    )
}

export { Pagination }
