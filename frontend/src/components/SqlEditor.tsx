import {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react'
import {Compartment, EditorState, Prec} from '@codemirror/state'
import {EditorView, keymap} from '@codemirror/view'
import {indentWithTab} from '@codemirror/commands'
import {basicSetup} from 'codemirror'
import {ifNotIn} from '@codemirror/autocomplete'
import type {Completion, CompletionContext, CompletionResult} from '@codemirror/autocomplete'
import {MySQL, PostgreSQL, SQLite, sql} from '@codemirror/lang-sql'
import {classHighlighter} from '@lezer/highlight'
import {syntaxHighlighting} from '@codemirror/language'
import {Button, Dropdown, Typography} from 'antd'
import {CaretRightOutlined} from '@ant-design/icons'
import type {Dialect} from '../sqlTemplates'

// 语法高亮走 classHighlighter：只给 token 挂稳定的 tok-* 类、不上色，
// 颜色全部由 style.css 的 --tok-* 令牌控制（随主题切换）。
// basicSetup 自带的 defaultHighlightStyle 是 fallback 档，被这个非 fallback 高亮器顶掉；
// 若不替换，DOM 里不会出现 tok-* 类，样式表里的语法色一行都不会命中。
const syntax = syntaxHighlighting(classHighlighter)

interface Props {
    value: string
    onChange: (v: string) => void
    dialect: Dialect
    running: boolean
    onRun: (sqlText: string) => void
    // 右键「收藏选中语句」：传入当前选中文本（仅有选区时菜单项可点）
    onFavorite?: (selected: string) => void
    // 右键「导入收藏 SQL」：弹导入面板（由 Workbench 承载）
    onImport?: () => void
    // 补全数据：当前库的 表名→列名；MySQL/PG 再给全部库（schema）名与当前库名（库/表/字段名补全）
    schema: Record<string, string[]>
    databases: string[]
    currentDb: string
}

// 编辑器命令接口：导入面板把改写后的 SQL 写回编辑器
export interface SqlEditorHandle {
    // 有选区替换选区，否则追加到文档末尾（文档非空且未以换行结尾时先补一个换行）
    insertSql: (text: string) => void
}

// lang-sql 补全结构：MySQL/PG 用嵌套 schema（库名→表→列）+ defaultSchema 把当前库的表提到顶层，
// 打字时顶层出 库名+表名，`别名.`/`表名.` 出列（FROM 别名也会被解析），`库名.` 出该库表；
// SQLite 单库直接用 表→列 的扁平结构
function langConfig(dialect: Dialect, schema: Record<string, string[]>, databases: string[], currentDb: string) {
    if (dialect === 'sqlite') return sql({dialect: SQLite, schema})
    const cmDialect = dialect === 'mysql' ? MySQL : PostgreSQL
    const ns: Record<string, Record<string, string[]>> = {}
    for (const db of databases) ns[db] = db === currentDb ? schema : {}
    if (currentDb && !(currentDb in ns)) ns[currentDb] = schema
    return sql({dialect: cmDialect, schema: ns, defaultSchema: currentDb || undefined})
}

// ===== 空位上下文补全：子句关键词后打空格即弹对应列表 =====
// FROM/JOIN/UPDATE/INTO 后 → 表名+库名；WHERE/AND/ON/BY/SELECT 等后 → 已引用表的字段并集
// （FROM 里写过的表都算，含别名场景）；USE 后 → 库名；LIMIT/OFFSET/UNION 后不打扰。
// lang-sql 自带源只在「正在打词」时触发，空格后不弹，这个源补上这块。
// ponytail: 用正则扫当前语句的最后一个子句关键词定位语境，字符串字面量里出现的关键词会误导
// （ifNotIn 只保证光标不在字符串/注释里）；升级路径 = Lezer 语法树回溯。
const TABLE_POS = new Set(['from', 'join', 'update', 'into'])
const SILENT_POS = new Set(['limit', 'offset', 'union', 'except', 'intersect'])
const CLAUSE_RE = /\b(from|join|update|into|use|where|select|set|on|having|and|or|by|order|group|values|limit|offset|union|except|intersect)\b/g
const REF_RE = /\b(?:from|join|update|into)\s+[`"[]?([\w$]+)/g

function ctxCompletion(dialect: Dialect, schema: Record<string, string[]>, databases: string[]) {
    const q = dialect === 'mysql' ? '`' : '"'
    const mk = (label: string, type: string): Completion => /^[A-Za-z_][\w$]*$/.test(label)
        ? {label, type}
        : {label, type, apply: q + label + q}
    const tables = Object.keys(schema).map(t => mk(t, 'type'))
    const dbs = dialect === 'sqlite' ? [] : databases.map(d => mk(d, 'namespace'))
    // 语句里写表名可能大小写与实际不一致，先精确后按小写兜底
    const byLower = new Map(Object.entries(schema).map(([k, v]) => [k.toLowerCase(), v]))
    return ifNotIn(['QuotedIdentifier', 'String', 'LineComment', 'BlockComment', '.'], (ctx: CompletionContext): CompletionResult | null => {
        const word = ctx.matchBefore(/[\w$]+/)
        const before = ctx.state.doc.sliceString(0, word ? word.from : ctx.pos)
        const stmt = before.slice(before.lastIndexOf(';') + 1)
        const kws = [...stmt.toLowerCase().matchAll(CLAUSE_RE)]
        const last = kws[kws.length - 1]
        const kw = last?.[1] ?? ''
        const seg = last ? stmt.slice((last.index ?? 0) + last[0].length) : ''
        const inTableList = TABLE_POS.has(kw) && !seg.includes('(')
        // 已引用表的字段并集（同名去重）
        const cols: Completion[] = []
        if (kw !== 'use' && !inTableList) {
            const seen = new Set<string>()
            for (const m of stmt.matchAll(REF_RE)) {
                for (const c of schema[m[1]] ?? byLower.get(m[1].toLowerCase()) ?? []) {
                    if (!seen.has(c)) {
                        seen.add(c)
                        cols.push(mk(c, 'property'))
                    }
                }
            }
        }
        let options: Completion[]
        if (SILENT_POS.has(kw)) {
            options = []
        } else if (kw === 'use') {
            options = dbs
        } else if (inTableList) {
            options = tables.concat(dbs)
        } else if (word) {
            // 正在打词：表名/库名/关键词由 lang-sql 自带源负责，这里只补列名避免重复
            options = cols
        } else {
            options = cols.concat(tables, dbs)
        }
        if (options.length === 0) return null
        return {options, from: word ? word.from : ctx.pos, validFor: /^\w*$/}
    })
}

// CodeMirror 6 包装：方言随数据源类型切换；Ctrl+Enter / 按钮 执行选中（无选中则全部）。
// 受控同步：updateListener + valueRef 判断，外部替换（右键模板）不会再触发 onChange。
// 语言扩展（方言 + 补全数据 + 空位上下文补全源）统一走 langComp，随数据一起重配。
// 自定义源通过 languageData 的 autocomplete 字段注册，与 sql() 自带的关键词/表名源并存。
function langExt(dialect: Dialect, schema: Record<string, string[]>, databases: string[], currentDb: string) {
    const src = ctxCompletion(dialect, schema, databases)
    return [
        langConfig(dialect, schema, databases, currentDb),
        EditorState.languageData.of(() => [{autocomplete: src}]),
    ]
}
const SqlEditor = forwardRef<SqlEditorHandle, Props>(function SqlEditor(
    {value, onChange, dialect, running, onRun, onFavorite, onImport, schema, databases, currentDb},
    ref,
) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | undefined>(undefined)
    const langComp = useRef(new Compartment)
    const valueRef = useRef(value)
    const onRunRef = useRef(onRun)
    const onChangeRef = useRef(onChange)
    const onFavoriteRef = useRef(onFavorite)
    const onImportRef = useRef(onImport)
    // 右键菜单位置与「有无选区」（决定收藏项可否点）
    const [menuState, setMenuState] = useState<{x: number; y: number; hasSel: boolean} | null>(null)
    valueRef.current = value
    onRunRef.current = onRun
    onChangeRef.current = onChange
    onFavoriteRef.current = onFavorite
    onImportRef.current = onImport

    // 受控 Dropdown + trigger=[] 不注册外部点击监听（与对象树右键菜单同一问题），
    // 点菜单外自己关
    useEffect(() => {
        if (menuState === null) return
        const onDown = (e: globalThis.MouseEvent) => {
            const t = e.target as HTMLElement | null
            if (t && t.closest('.ant-dropdown')) return
            setMenuState(null)
        }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
    }, [menuState])

    useImperativeHandle(ref, () => ({
        insertSql(text: string) {
            const v = viewRef.current
            if (!v) return
            const sel = v.state.selection.main
            if (!sel.empty) {
                v.dispatch({changes: {from: sel.from, to: sel.to, insert: text}})
                return
            }
            const doc = v.state.doc
            const sep = doc.length > 0 && !doc.toString().endsWith('\n') ? '\n' : ''
            v.dispatch({changes: {from: doc.length, to: doc.length, insert: sep + text}})
        },
    }), [])

    function selectedOrAll(v: EditorView): string {
        const sel = v.state.selection.main
        return sel.empty ? v.state.doc.toString() : v.state.sliceDoc(sel.from, sel.to)
    }

    useEffect(() => {
        const view = new EditorView({
            state: EditorState.create({
                doc: valueRef.current,
                extensions: [
                    basicSetup,
                    keymap.of([indentWithTab]),
                    syntax,
                    // basicSetup 的默认键位表把 Mod-Enter 绑成插入空行，必须用 Prec.high 压过它
                    Prec.high(keymap.of([{
                        key: 'Mod-Enter',
                        preventDefault: true,
                        run: v => {
                            onRunRef.current(selectedOrAll(v))
                            return true
                        },
                    }])),
                    langComp.current.of(langExt(dialect, schema, databases, currentDb)),
                    EditorView.updateListener.of(u => {
                        if (u.docChanged && u.state.doc.toString() !== valueRef.current) {
                            onChangeRef.current(u.state.doc.toString())
                        }
                    }),
                    // 右键弹自定义菜单（收藏选中语句 / 导入收藏 SQL），拦掉浏览器默认菜单
                    EditorView.domEventHandlers({
                        contextmenu(ev, view) {
                            ev.preventDefault()
                            const m = ev as MouseEvent
                            const sel = view.state.selection.main
                            setMenuState({x: m.clientX, y: m.clientY, hasSel: !sel.empty})
                        },
                    }),
                    // 现代化外观：编辑器本体（光标/选区/活动行/槽道）+ 补全弹层（圆角卡片、
                    // 选中行、圆角彩色字母图标）+ 搜索面板。颜色全部引用 style.css 的设计令牌
                    // （CSS 变量），亮暗主题切换即时跟随，编辑器无需重建。
                    // EditorView.theme 压过 CM 内置基础主题——除选区与括号匹配：内置规则用了
                    // 5 层类选择器（&light.cm-focused > .cm-scroller > .cm-selectionLayer …），
                    // 生成的选择器压不过，这两条必须 !important 才能真正接管（否则聚焦时选区
                    // 一直是内置浅紫 #d7d4f0，不随主题）。
                    EditorView.theme({
                        '&': {height: '100%', fontSize: 13, fontFamily: 'var(--font-mono)', color: 'var(--text-1)'},
                        '.cm-scroller': {overflow: 'auto'},
                        '.cm-content': {padding: '8px 0 60px'},
                        '.cm-cursor': {borderLeft: '2px solid var(--accent)'},
                        '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {backgroundColor: 'rgba(var(--accent-rgb), 0.28) !important'},
                        '.cm-activeLine': {backgroundColor: 'var(--bg-hover)'},
                        '.cm-gutters': {backgroundColor: 'var(--bg-inset)', color: 'var(--text-3)', border: 'none', borderRight: '1px solid var(--border)'},
                        '.cm-activeLineGutter': {backgroundColor: 'transparent', color: 'var(--text-2)'},
                        '.cm-matchingBracket': {backgroundColor: 'rgba(var(--accent-rgb), 0.14) !important', color: 'inherit', outline: 'none', borderBottom: '1px solid rgba(var(--accent-rgb), 0.5)'},
                        '.cm-selectionMatch': {backgroundColor: 'rgba(var(--accent-rgb), 0.10)'},
                        // ---- 补全弹层 ----
                        '.cm-tooltip.cm-tooltip-autocomplete': {
                            border: '1px solid var(--border)',
                            borderRadius: '8px',
                            boxShadow: 'var(--shadow-pop)',
                            background: 'var(--bg-card)',
                            padding: '4px',
                            maxHeight: '16em',
                        },
                        '.cm-tooltip-autocomplete ul li': {
                            borderRadius: '5px',
                            padding: '4px 8px 4px 6px',
                            color: 'var(--text-1)',
                            lineHeight: '1.5',
                            fontSize: '12.5px',
                        },
                        '.cm-tooltip-autocomplete ul li[aria-selected]': {backgroundColor: 'var(--bg-active)', color: 'var(--text-1)'},
                        '.cm-completionMatchedText': {color: 'var(--accent)', fontWeight: '600', textDecoration: 'none'},
                        // 图标：CM 默认的符号图标（ƒ ▣ 等）换成 14px 圆角色块字母
                        // （字母色取亮暗两主题下都可读的中间亮度）
                        '.cm-completionIcon': {fontSize: '0', paddingRight: '0', marginRight: '7px', opacity: '1'},
                        '.cm-completionIcon::before': {
                            content: '""', display: 'inline-block', width: '14px', height: '14px',
                            borderRadius: '4px', fontSize: '9px', fontWeight: '700',
                            lineHeight: '14px', textAlign: 'center', verticalAlign: 'middle',
                        },
                        '.cm-completionIcon-keyword::before': {content: '"K"', color: '#FF8A7A', backgroundColor: 'rgba(255, 123, 114, 0.15)'},
                        '.cm-completionIcon-type::before, .cm-completionIcon-class::before': {content: '"T"', color: '#D9A35A', backgroundColor: 'rgba(191, 121, 33, 0.18)'},
                        '.cm-completionIcon-property::before': {content: '"C"', color: '#6CB0F8', backgroundColor: 'rgba(9, 105, 218, 0.16)'},
                        '.cm-completionIcon-namespace::before': {content: '"D"', color: '#5DBE7E', backgroundColor: 'rgba(26, 127, 55, 0.16)'},
                        '.cm-completionIcon-variable::before, .cm-completionIcon-text::before': {content: '"V"', color: '#9AA0A6', backgroundColor: 'rgba(87, 96, 106, 0.16)'},
                        '.cm-completionIcon-function::before, .cm-completionIcon-method::before': {content: '"F"', color: '#FF8A7A', backgroundColor: 'rgba(255, 123, 114, 0.15)'},
                        // 选中项的图标提示浮层
                        '.cm-tooltip.cm-completionInfo': {border: '1px solid var(--border)', borderRadius: '6px', boxShadow: 'var(--shadow-pop)', background: 'var(--bg-card)', fontSize: '12px'},
                        // ---- 搜索面板（basicSetup 自带 Ctrl+F）----
                        '.cm-panels': {backgroundColor: 'var(--bg-card)', color: 'var(--text-1)', borderColor: 'var(--border)', fontFamily: 'var(--font-ui)'},
                        '.cm-panels input, .cm-panels button': {borderRadius: '4px', borderColor: 'var(--border-strong)'},
                        '.cm-searchMatch': {backgroundColor: 'rgba(var(--accent-rgb), 0.20)'},
                        '.cm-searchMatch-selected': {backgroundColor: 'rgba(var(--accent-rgb), 0.38)'},
                    }),
                ],
            }),
            parent: hostRef.current!,
        })
        viewRef.current = view
        return () => {
            view.destroy()
            viewRef.current = undefined
        }
        // 编辑器只创建一次，值/回调通过 ref 传递
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // 外部值（右键模板）与编辑器不同步时整体替换
    useEffect(() => {
        const v = viewRef.current
        if (v && value !== v.state.doc.toString()) {
            v.dispatch({changes: {from: 0, to: v.state.doc.length, insert: value}})
        }
    }, [value])

    // 数据源类型 / 补全数据变化时重配语言（方言 + 库表列补全 + 空位上下文补全）
    useEffect(() => {
        viewRef.current?.dispatch({
            effects: langComp.current.reconfigure(langExt(dialect, schema, databases, currentDb)),
        })
    }, [dialect, schema, databases, currentDb])

    return (
        <div style={{
            height: '100%', display: 'flex', flexDirection: 'column',
            border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden', background: 'var(--bg-card)',
        }}>
            <div style={{
                padding: '3px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                borderBottom: '1px solid var(--border)', background: 'var(--bg-inset)',
            }}>
                <Typography.Text type="secondary" style={{fontSize: 12}}>
                    Ctrl+Enter 执行选中语句，未选中则执行全部
                </Typography.Text>
                <Button type="primary" size="small" icon={<CaretRightOutlined/>}
                        loading={running}
                        onClick={() => {
                            const v = viewRef.current
                            if (v) onRunRef.current(selectedOrAll(v))
                        }}>
                    执行
                </Button>
            </div>
            <div ref={hostRef} style={{flex: 1, minHeight: 0}}/>
            <Dropdown
                open={menuState !== null}
                trigger={[]}
                menu={{
                    items: [
                        {key: 'fav', label: '收藏选中语句', disabled: menuState === null || !menuState.hasSel},
                        {key: 'import', label: '导入收藏 SQL'},
                    ],
                    onClick: ({key}) => {
                        if (key === 'fav') {
                            const v = viewRef.current
                            const sel = v?.state.selection.main
                            if (v && sel && !sel.empty) onFavoriteRef.current?.(v.state.sliceDoc(sel.from, sel.to))
                        } else if (key === 'import') {
                            onImportRef.current?.()
                        }
                        setMenuState(null)
                    },
                }}
                overlayStyle={menuState
                    ? {position: 'fixed', left: menuState.x, top: menuState.y, zIndex: 1000}
                    : undefined}
                onOpenChange={open => {
                    if (!open) setMenuState(null)
                }}
            >
                {/* 锚点必须零宽：antd v6 的 Dropdown 默认把弹层 minWidth 设成锚点宽度，
                    这个 div 在纵向 flex 容器里会被拉伸成编辑器全宽，菜单就跟着变全宽、
                    定位到光标后越出屏幕。压成 0×0 后弹层回到内容自适应宽。 */}
                <div style={{width: 0, height: 0, flex: 'none'}}/>
            </Dropdown>
        </div>
    )
})

export default SqlEditor
