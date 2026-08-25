import {useEffect, useRef} from 'react'
import {Compartment, EditorState, Prec} from '@codemirror/state'
import {EditorView, keymap} from '@codemirror/view'
import {indentWithTab} from '@codemirror/commands'
import {basicSetup} from 'codemirror'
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

// CodeMirror 6 包装：方言随数据源类型切换；Ctrl+Enter / 按钮 执行选中（无选中则全部）。
// 受控同步：updateListener + valueRef 判断，外部替换（右键模板）不会再触发 onChange。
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
                    langComp.current.of(langConfig(mysql, schema, databases, currentDb)),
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

    // 数据源类型 / 补全数据变化时重配语言（方言 + 库表列补全）
    useEffect(() => {
        viewRef.current?.dispatch({
            effects: langComp.current.reconfigure(langConfig(mysql, schema, databases, currentDb)),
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
