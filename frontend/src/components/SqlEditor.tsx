import {useEffect, useRef} from 'react'
import {Compartment, EditorState, Prec} from '@codemirror/state'
import {EditorView, keymap} from '@codemirror/view'
import {indentWithTab} from '@codemirror/commands'
import {basicSetup} from 'codemirror'
import {ifNotIn} from '@codemirror/autocomplete'
import type {Completion, CompletionContext, CompletionResult} from '@codemirror/autocomplete'
import {MySQL, SQLite, sql} from '@codemirror/lang-sql'
import {Button, Typography} from 'antd'
import {CaretRightOutlined} from '@ant-design/icons'

interface Props {
    value: string
    onChange: (v: string) => void
    mysql: boolean
    running: boolean
    onRun: (sqlText: string) => void
    // 补全数据：当前库的 表名→列名；MySQL 再给全部库名与当前库名（库名/表名/字段名补全）
    schema: Record<string, string[]>
    databases: string[]
    currentDb: string
}

// lang-sql 补全结构：MySQL 用嵌套 schema（库名→表→列）+ defaultSchema 把当前库的表提到顶层，
// 打字时顶层出 库名+表名，`别名.`/`表名.` 出列（FROM 别名也会被解析），`库名.` 出该库表；
// SQLite 单库直接用 表→列 的扁平结构
function langConfig(mysql: boolean, schema: Record<string, string[]>, databases: string[], currentDb: string) {
    if (!mysql) return sql({dialect: SQLite, schema})
    const ns: Record<string, Record<string, string[]>> = {}
    for (const db of databases) ns[db] = db === currentDb ? schema : {}
    if (currentDb && !(currentDb in ns)) ns[currentDb] = schema
    return sql({dialect: MySQL, schema: ns, defaultSchema: currentDb || undefined})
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

function ctxCompletion(mysql: boolean, schema: Record<string, string[]>, databases: string[]) {
    const mk = (label: string, type: string): Completion => /^[A-Za-z_][\w$]*$/.test(label)
        ? {label, type}
        : {label, type, apply: (mysql ? '`' : '"') + label + (mysql ? '`' : '"')}
    const tables = Object.keys(schema).map(t => mk(t, 'type'))
    const dbs = mysql ? databases.map(d => mk(d, 'namespace')) : []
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
function langExt(mysql: boolean, schema: Record<string, string[]>, databases: string[], currentDb: string) {
    const src = ctxCompletion(mysql, schema, databases)
    return [
        langConfig(mysql, schema, databases, currentDb),
        EditorState.languageData.of(() => [{autocomplete: src}]),
    ]
}
export default function SqlEditor({value, onChange, mysql, running, onRun, schema, databases, currentDb}: Props) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | undefined>(undefined)
    const langComp = useRef(new Compartment)
    const valueRef = useRef(value)
    const onRunRef = useRef(onRun)
    const onChangeRef = useRef(onChange)
    valueRef.current = value
    onRunRef.current = onRun
    onChangeRef.current = onChange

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
                    // basicSetup 的默认键位表把 Mod-Enter 绑成插入空行，必须用 Prec.high 压过它
                    Prec.high(keymap.of([{
                        key: 'Mod-Enter',
                        preventDefault: true,
                        run: v => {
                            onRunRef.current(selectedOrAll(v))
                            return true
                        },
                    }])),
                    langComp.current.of(langExt(mysql, schema, databases, currentDb)),
                    EditorView.updateListener.of(u => {
                        if (u.docChanged && u.state.doc.toString() !== valueRef.current) {
                            onChangeRef.current(u.state.doc.toString())
                        }
                    }),
                    EditorView.theme({
                        '&': {height: '100%', fontSize: 13, fontFamily: "ui-monospace, 'Cascadia Code', Consolas, Menlo, monospace"},
                        '.cm-scroller': {overflow: 'auto'},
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
            effects: langComp.current.reconfigure(langExt(mysql, schema, databases, currentDb)),
        })
    }, [mysql, schema, databases, currentDb])

    return (
        <div style={{
            height: '100%', display: 'flex', flexDirection: 'column',
            border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden', background: '#fff',
        }}>
            <div style={{
                padding: '3px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                borderBottom: '1px solid var(--hairline)', background: '#fbfcfd',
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
        </div>
    )
}
