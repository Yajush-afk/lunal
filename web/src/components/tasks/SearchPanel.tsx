import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { IconChevronRight, IconClose, IconError, IconFileSearch, IconMore, IconReload, IconSearch } from '@/icons'
import PanelNote from '@/components/tasks/PanelNote'
import { EntryIcon } from '@/components/tasks/fileBits'
import UiSpinner from '@/components/ui/Spinner'
import type { OpenOptions } from '@/hooks/useEditorTabs'
import { useFileSearch, useReplaceInFiles, type SearchMatch, type SearchParams, type Task } from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { replaceScope } from '@/lib/searchReplace'
import { toast } from '@/lib/toast'
import { confirm } from '@/components/ui/ConfirmDialog'

/*
 * The Search view: the query with Match Case, Match Whole Word and
 * Use Regular Expression; Replace (all, or per file); files to include and
 * exclude; results grouped by file. Searches as you type.
 */

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const replacementCount = ({ replaced, files }: { replaced: number; files: number }) =>
  `Replaced ${plural(replaced, 'occurrence')} in ${plural(files, 'file')}`

export default function SearchPanel({
  task,
  focusNonce,
  onOpen,
}: {
  task: Task
  /** Changes when ⌘⇧F asks for the search box. */
  focusNonce: number
  onOpen: (path: string, options?: OpenOptions) => void
}) {
  const [query, setQuery] = useState('')
  const [replace, setReplace] = useState('')
  const [showReplace, setShowReplace] = useState(false)
  const [showGlobs, setShowGlobs] = useState(false)
  const [include, setInclude] = useState('')
  const [exclude, setExclude] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regex, setRegex] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const params = useMemo<SearchParams>(
    () => ({ query, regex, matchCase, wholeWord, include, exclude }),
    [query, regex, matchCase, wholeWord, include, exclude],
  )
  // Searches once typing pauses.
  const [settled, setSettled] = useState<SearchParams | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(params.query ? params : null)
      setDismissed(new Set())
    }, 250)
    return () => clearTimeout(timer)
  }, [params])

  useEffect(() => {
    if (!focusNonce) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusNonce])

  const search = useFileSearch(task.id, settled)
  const replaceAll = useReplaceInFiles(task.id)
  const report = replaceAll.data
  const locked = task.status === 'RUNNING' || task.archived
  const files = (settled && search.data?.files.filter((file) => !dismissed.has(file.path))) || []
  const count = files.reduce((sum, file) => sum + file.matches.reduce((n, match) => n + match.ranges.length, 0), 0)

  const scope = locked || replaceAll.isPending ? null : replaceScope(params, settled, search, files)
  const canReplace = scope !== null
  const confirming = useRef<{ stale: boolean } | null>(null)
  // A refresh can invalidate a confirmation even if the search text stays the same.
  useLayoutEffect(() => {
    if (confirming.current) confirming.current.stale = true
  }, [params, replace, dismissed, search.data, canReplace])
  useLayoutEffect(() => {
    return () => {
      confirming.current = null
    }
  }, [task.id])

  const doReplace = async (path?: string) => {
    if (!canReplace) return
    const paths = path === undefined ? scope.paths : [path]
    if (paths.length > 500) {
      toast.error('Narrow your search to 500 files or fewer to replace all matches.')
      return
    }
    const input = { ...scope, replace, paths }
    const pending = { stale: false }
    confirming.current = pending
    const warning = search.data?.truncated
      ? ' Only some results are shown. This replaces every match in the selected files and leaves other files alone.'
      : ''
    const ok = await confirm({
      title: `Replace all matches in ${plural(paths.length, 'file')}?`,
      description: `Replace "${input.query}" with "${replace}".${warning}`,
      confirmLabel: 'Replace',
      danger: false,
    })
    if (confirming.current !== pending) return
    confirming.current = null
    if (!ok) return
    if (pending.stale) {
      toast.info('The search changed. Review the results and try again.')
      return
    }
    replaceAll.mutate(input, {
      onSuccess: (done) => {
        if (!done.failed?.length) toast.success(replacementCount(done))
      },
      onError: (error) => toast.error("Couldn't replace", { description: apiErrorMessage(error) }),
    })
  }

  const toggle = (path: string) =>
    setCollapsed((set) => {
      const next = new Set(set)
      if (!next.delete(path)) next.add(path)
      return next
    })

  return (
    <div className="flex h-full flex-col text-[13px]">
      <div className="flex shrink-0 gap-1 px-2 pt-2 pb-1">
        <button
          type="button"
          onClick={() => setShowReplace((value) => !value)}
          aria-label="Toggle Replace"
          title="Toggle Replace"
          aria-expanded={showReplace}
          className="mt-[2px] flex size-[22px] shrink-0 items-center justify-center self-start rounded-[4px] text-fg-muted hover:bg-wash-strong hover:text-foreground"
        >
          <IconChevronRight className={`size-4 transition-transform duration-150 ${showReplace ? 'rotate-90' : ''}`} />
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Field>
            <textarea
              ref={inputRef}
              rows={1}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && !event.shiftKey && event.preventDefault()}
              placeholder="Search"
              aria-label="Search"
              className="field-sizing-content max-h-32 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-[3px] leading-[18px] outline-none placeholder:text-fg-faint"
            />
            <Toggle on={matchCase} onClick={() => setMatchCase(!matchCase)} label="Match Case">
              Aa
            </Toggle>
            <Toggle on={wholeWord} onClick={() => setWholeWord(!wholeWord)} label="Match Whole Word">
              <span className="underline decoration-1 underline-offset-2">ab</span>
            </Toggle>
            <Toggle on={regex} onClick={() => setRegex(!regex)} label="Use Regular Expression">
              .*
            </Toggle>
          </Field>
          {showReplace && (
            <div className="flex gap-1">
              <Field>
                <input
                  value={replace}
                  onChange={(event) => setReplace(event.target.value)}
                  onKeyDown={(event) => event.key === 'Enter' && (event.metaKey || event.ctrlKey) && doReplace()}
                  placeholder="Replace"
                  aria-label="Replace"
                  className="min-w-0 flex-1 bg-transparent px-1.5 py-[3px] leading-[18px] outline-none placeholder:text-fg-faint"
                />
              </Field>
              <IconAction label="Replace All (⌘Enter)" onClick={() => doReplace()} disabled={!canReplace}>
                {replaceAll.isPending ? <UiSpinner className="size-3.5" /> : <ReplaceAllIcon />}
              </IconAction>
            </div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 justify-end px-2">
        <IconAction label="Toggle Search Details" onClick={() => setShowGlobs((value) => !value)} active={showGlobs}>
          <IconMore />
        </IconAction>
      </div>
      {showGlobs && (
        <div className="flex shrink-0 flex-col gap-1 px-2 pb-1 pl-[34px]">
          <label className="text-[11.5px] text-fg-subtle">
            files to include
            <Field>
              <input
                value={include}
                onChange={(event) => setInclude(event.target.value)}
                placeholder="e.g. *.ts, src/**/include"
                className="min-w-0 flex-1 bg-transparent px-1.5 py-[3px] text-[13px] leading-[18px] text-foreground outline-none placeholder:text-fg-faint"
              />
            </Field>
          </label>
          <label className="text-[11.5px] text-fg-subtle">
            files to exclude
            <Field>
              <input
                value={exclude}
                onChange={(event) => setExclude(event.target.value)}
                placeholder="e.g. *.ts, src/**/exclude"
                className="min-w-0 flex-1 bg-transparent px-1.5 py-[3px] text-[13px] leading-[18px] text-foreground outline-none placeholder:text-fg-faint"
              />
            </Field>
          </label>
        </div>
      )}

      {!!report?.failed?.length && (
        <div role="alert" className="mx-2 my-1 max-h-[40%] shrink-0 overflow-auto rounded-md bg-wash px-2 py-1.5 text-[12px]">
          <div className="flex items-start justify-between gap-1">
            <span>{report.files ? replacementCount(report) : 'No files changed'}</span>
            <IconAction label="Dismiss replacement report" onClick={() => replaceAll.reset()}>
              <IconClose />
            </IconAction>
          </div>
          <div className="text-danger">Couldn’t update {plural(report.failed.length, 'file')}</div>
          <ul className="font-mono break-all whitespace-pre-wrap">
            {report.failed.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
          {!!report.changed?.length && (
            <details className="mt-1">
              <summary className="cursor-pointer text-fg-subtle">Changed files</summary>
              <ul className="font-mono break-all whitespace-pre-wrap">
                {report.changed.map((path) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {settled && (
        <div className="flex h-[22px] shrink-0 items-center gap-1 px-2 pl-[34px] text-[12px] text-fg-subtle">
          <span className="min-w-0 flex-1 truncate">
            {search.isError
              ? apiErrorMessage(search.error, 'Search failed.')
              : search.isFetching && !search.data
                ? 'Searching…'
                : files.length
                  ? `${plural(count, 'result')} in ${plural(files.length, 'file')}${search.data?.truncated ? ' (showing the first)' : ''}`
                  : 'No results found.'}
          </span>
          {search.isFetching && <UiSpinner className="size-3" />}
          <IconAction label="Refresh" onClick={() => void search.refetch()}>
            <IconReload />
          </IconAction>
          <IconAction
            label={collapsed.size ? 'Expand All' : 'Collapse All'}
            onClick={() => setCollapsed(collapsed.size ? new Set() : new Set(files.map((file) => file.path)))}
          >
            <IconChevronRight className={collapsed.size ? '' : 'rotate-90'} />
          </IconAction>
          <IconAction
            label="Clear Search Results"
            onClick={() => {
              setQuery('')
              setReplace('')
            }}
          >
            <IconClose />
          </IconAction>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {!settled ? (
          <PanelNote icon={<IconSearch />} title="Search the repo" hint="Type above to find text in every file" />
        ) : search.isError ? (
          <PanelNote icon={<IconError />} title="Search failed" hint={apiErrorMessage(search.error, 'Try again in a moment')} />
        ) : search.data && !files.length ? (
          <PanelNote icon={<IconFileSearch />} title="No results" hint="Try other words, or loosen the filters" />
        ) : null}
        {files.map((file) => {
          const slash = file.path.lastIndexOf('/')
          const name = file.path.slice(slash + 1)
          const open = !collapsed.has(file.path)
          const hits = file.matches.reduce((n, match) => n + match.ranges.length, 0)
          return (
            <div key={file.path}>
              <div className="group/file flex h-[22px] items-center pr-2 pl-2 hover:bg-wash" title={file.path}>
                <button
                  type="button"
                  onClick={() => toggle(file.path)}
                  aria-expanded={open}
                  className="flex h-full min-w-0 flex-1 items-center gap-1 text-left"
                >
                  <IconChevronRight className={`size-4 shrink-0 text-fg-muted ${open ? 'rotate-90' : ''}`} />
                  <EntryIcon name={name} />
                  <span className="shrink-0 truncate">{name}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-fg-faint">{slash > 0 ? file.path.slice(0, slash) : ''}</span>
                </button>
                <span className="hidden items-center group-hover/file:flex touch:flex">
                  {showReplace && !locked && (
                    <IconAction label="Replace All in File" onClick={() => doReplace(file.path)} disabled={!canReplace}>
                      <ReplaceAllIcon />
                    </IconAction>
                  )}
                  <IconAction label="Dismiss" onClick={() => setDismissed((set) => new Set(set).add(file.path))}>
                    <IconClose />
                  </IconAction>
                </span>
                <span className="ml-1 min-w-[18px] rounded-full bg-wash-strong px-1.5 text-center text-[11px] leading-[18px] tabular-nums">
                  {hits}
                </span>
              </div>
              {open &&
                file.matches.map((match) => (
                  <MatchRow
                    key={match.line}
                    match={match}
                    replacement={showReplace && replace !== '' ? replace : null}
                    onOpen={(pin) =>
                      onOpen(file.path, {
                        pin,
                        line: match.line,
                        column: match.column,
                        length: match.ranges[0] ? match.ranges[0][1] - match.ranges[0][0] : 0,
                      })
                    }
                  />
                ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** A matching line: its text with the matches marked (and the replacement, while replacing). */
function MatchRow({ match, replacement, onOpen }: { match: SearchMatch; replacement: string | null; onOpen: (pin: boolean) => void }) {
  const parts: ReactNode[] = []
  let at = 0
  match.ranges.forEach(([start, end], index) => {
    parts.push(match.text.slice(at, start))
    const found = match.text.slice(start, end)
    parts.push(
      replacement === null ? (
        <mark key={index} className="rounded-[2px] bg-[#ea5c0055] text-inherit outline outline-[#ea5c00aa]">
          {found}
        </mark>
      ) : (
        <span key={index}>
          <del className="bg-[#ff000033] text-inherit">{found}</del>
          <ins className="bg-[#9ccc2c33] text-inherit no-underline">{replacement}</ins>
        </span>
      ),
    )
    at = end
  })
  parts.push(match.text.slice(at))
  return (
    <button
      type="button"
      onClick={() => onOpen(false)}
      onDoubleClick={() => onOpen(true)}
      title={`Line ${match.line}`}
      className="flex h-[22px] w-full items-center pr-2 pl-[52px] text-left hover:bg-wash"
    >
      <span className="truncate whitespace-pre text-fg-muted">{parts}</span>
    </button>
  )
}

function Field({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-start rounded-[4px] border border-border bg-wash pr-0.5 focus-within:border-[#0078d4]">
      {children}
    </div>
  )
}

function Toggle({ on, onClick, label, children }: { on: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      aria-label={label}
      title={label}
      className={`mt-[2px] flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[3px] border px-0.5 font-mono text-[11.5px] ${
        on ? 'border-[#0078d4] bg-[#0078d433] text-foreground' : 'border-transparent text-fg-muted hover:bg-wash-strong'
      }`}
    >
      {children}
    </button>
  )
}

function IconAction({
  label,
  onClick,
  disabled,
  active,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex size-[22px] shrink-0 items-center justify-center rounded-[4px] text-fg-muted hover:bg-wash-strong hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent [&>svg]:size-4 ${
        active ? 'bg-wash-strong text-foreground' : ''
      }`}
    >
      {children}
    </button>
  )
}

/** The Replace All glyph: "ab" → "ac" with a check. */
function ReplaceAllIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden>
      <path d="M3 3.5h4M3 6h4M9.5 4.5l2 2 3-3.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 10h10M3 12.5h6" strokeLinecap="round" />
    </svg>
  )
}
