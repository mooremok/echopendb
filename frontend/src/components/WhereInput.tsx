import {useEffect, useRef} from 'react'
import {Compartment, EditorState, Prec} from '@codemirror/state'
import {EditorView, keymap, placeholder} from '@codemirror/view'
import {history, historyKeymap} from '@codemirror/commands'
import {autocompletion, acceptCompletion, closeBrackets, ifNotIn, type CompletionResult} from '@codemirror/autocomplete'
import {MySQL, PostgreSQL, SQLite, sql} from '@codemirror/lang-sql'
import {classHighlighter} from '@lezer/highlight'
import {syntaxHighlighting} from '@codemirror/language'
import {Button, Tooltip} from 'antd'
import {CloseCircleOutlined, SearchOutlined} from '@ant-design/icons'
import type {Dialect} from '../sqlTemplates'
import {fragPlan} from '../sqlTemplates'

interface Props {
    dialect: Dialect
    dbName: string
    tableName: string
    columns: string[] // 当前表的列名（字段联想数据源）
    value: string
    onChange: (v: string) => void
    onApply: () => void // 应用过滤：Enter / 搜索按钮
}

// 与 SqlEditor 同一套 classHighlighter：tok-* 类不上色，颜色由 style.css 的令牌控制
const syntax = syntaxHighlighting(classHighlighter)

// 方言 + 单表 schema（`表名.` 前缀也能出列）；字段/关键词联想源复用 SqlEditor 的
// 「空格即弹」模式：打词中只补字段（关键词让给 lang-sql 自带源），空格后字段+连接关键词，
// 候选计算在 sqlTemplates.fragPlan（纯函数，带自检）
function langExt(dialect: Dialect, dbName: string, tableName: string, columns: string[]) {
    const schema = {[tableName]: columns}
    const lang = dialect === 'mysql'
        ? sql({dialect: MySQL, schema: {[dbName]: schema}, defaultSchema: dbName || undefined})
        : dialect === 'postgres'
            ? sql({dialect: PostgreSQL, schema: {[dbName]: schema}, defaultSchema: dbName || undefined})
            : sql({dialect: SQLite, schema})
    const src = ifNotIn(['QuotedIdentifier', 'String', 'LineComment', 'BlockComment', '.'], (ctx): CompletionResult | null => {
        const plan = fragPlan(ctx.state.doc.sliceString(0, ctx.pos), columns, dialect)
        if (plan.options.length === 0) return null
        return {
            options: plan.options.map(o => o.quoted === undefined
                ? {label: o.label, type: o.type}
                : {label: o.label, type: o.type, apply: o.quoted}),
            from: ctx.pos - plan.fromOffset,
            validFor: /^\w*$/,
        }
    })
    return [lang, EditorState.languageData.of(() => [{autocomplete: src}])]
}

// 单行编辑器主题：弹层样式与 SqlEditor 同款（本组件只出 keyword/property 两类图标）
const theme = EditorView.theme({
    '&': {height: '100%', fontSize: 13, fontFamily: 'var(--font-mono)', color: 'var(--text-1)'},
    '&.cm-focused': {outline: 'none'},
    '.cm-scroller': {overflow: 'hidden', lineHeight: '30px'},
    '.cm-content': {padding: '0 6px', caretColor: 'var(--accent)'},
    '.cm-cursor': {borderLeft: '2px solid var(--accent)'},
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {backgroundColor: 'rgba(var(--accent-rgb), 0.28) !important'},
    '.cm-placeholder': {color: 'var(--text-3)'},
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
    '.cm-completionIcon': {fontSize: '0', paddingRight: '0', marginRight: '7px', opacity: '1'},
    '.cm-completionIcon::before': {
        content: '""', display: 'inline-block', width: '14px', height: '14px',
        borderRadius: '4px', fontSize: '9px', fontWeight: '700',
        lineHeight: '14px', textAlign: 'center', verticalAlign: 'middle',
    },
    '.cm-completionIcon-keyword::before': {content: '"K"', color: '#FF8A7A', backgroundColor: 'rgba(255, 123, 114, 0.15)'},
    '.cm-completionIcon-property::before': {content: '"C"', color: '#6CB0F8', backgroundColor: 'rgba(9, 105, 218, 0.16)'},
})

// 表数据页的 WHERE 过滤输入：单行 CodeMirror（SQL 高亮 + 字段/关键词联想），左侧 WHERE
// 标签声明前缀已内置。受控同步 / compartment 重配 与 SqlEditor 同一套
export default function WhereInput({dialect, dbName, tableName, columns, value, onChange, onApply}: Props) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | undefined>(undefined)
    const langComp = useRef(new Compartment)
    const valueRef = useRef(value)
    const onChangeRef = useRef(onChange)
    const onApplyRef = useRef(onApply)
    valueRef.current = value
    onChangeRef.current = onChange
    onApplyRef.current = onApply

    useEffect(() => {
        const view = new EditorView({
            state: EditorState.create({
                doc: valueRef.current,
                extensions: [
                    history(),
                    closeBrackets(),
                    autocompletion(),
                    syntax,
                    placeholder('如 id > 100 AND name LIKE \'a%\''),
                    langComp.current.of(langExt(dialect, dbName, tableName, columns)),
                    keymap.of(historyKeymap),
                    // Enter：补全弹层开着先收补全，否则应用过滤
                    Prec.high(keymap.of([{
                        key: 'Enter',
                        preventDefault: true,
                        run: v => {
                            if (acceptCompletion(v)) return true
                            onApplyRef.current()
                            return true
                        },
                    }])),
                    theme,
                    EditorView.updateListener.of(u => {
                        if (!u.docChanged) return
                        const s = u.state.doc.toString()
                        // 单行约束：粘贴进来的换行拍平为空格
                        const flat = s.replace(/\s*[\r\n]+\s*/g, ' ')
                        if (flat !== s) {
                            u.view.dispatch({changes: {from: 0, to: s.length, insert: flat}})
                            return
                        }
                        if (s !== valueRef.current) onChangeRef.current(s)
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
        // 编辑器只创建一次，值/回调经 ref 传递；方言与联想数据走下方 compartment
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // 外部值（关联跳转灌入的定位条件）与编辑器不同步时整体替换
    useEffect(() => {
        const v = viewRef.current
        if (v && value !== v.state.doc.toString()) {
            v.dispatch({changes: {from: 0, to: v.state.doc.length, insert: value}})
        }
    }, [value])

    // 库类型 / 表 / 列集变化时重配（方言 + 字段联想）
    useEffect(() => {
        viewRef.current?.dispatch({effects: langComp.current.reconfigure(langExt(dialect, dbName, tableName, columns))})
    }, [dialect, dbName, tableName, columns])

    return (
        <div className="where-input">
            <Tooltip title="条件会拼在 WHERE 后面，不用再写 WHERE 关键词">
                <span className="where-chip">WHERE</span>
            </Tooltip>
            <div ref={hostRef} style={{flex: 1, minWidth: 0, height: '100%'}}/>
            {value !== '' && (
                <Button type="text" size="small" className="where-btn" icon={<CloseCircleOutlined/>} title="清空"
                        onClick={() => {
                            const v = viewRef.current
                            v?.dispatch({changes: {from: 0, to: v.state.doc.length, insert: ''}})
                            v?.focus()
                        }}/>
            )}
            <Button type="text" size="small" className="where-btn" icon={<SearchOutlined/>} title="应用过滤（Enter）"
                    onClick={() => onApplyRef.current()}/>
        </div>
    )
}
