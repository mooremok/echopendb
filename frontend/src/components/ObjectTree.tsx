import {forwardRef, memo, useEffect, useImperativeHandle, useMemo, useState} from 'react'
import type {Key, MouseEvent} from 'react'
import {App as AntApp, Button, Dropdown, Empty, Input, Tag, Tooltip, Tree} from 'antd'
import type {DataNode, EventDataNode} from 'antd/es/tree'
import type {MenuProps} from 'antd'
import {
    ClearOutlined, CodeOutlined, CommentOutlined, DatabaseOutlined, DeleteOutlined, EditOutlined,
    EyeOutlined, FolderOpenOutlined, LoadingOutlined, PlusOutlined, ProfileOutlined,
    ReloadOutlined, SearchOutlined, TableOutlined,
} from '@ant-design/icons'
import {api, ColumnInfo, DataSource, errMsg, TableInfo, writeClientLog} from '../api'
import type {Dialect, SQLKind} from '../sqlTemplates'
import {DIALECT_LABEL, toDialect} from '../sqlTemplates'

// 可辨识联合：按 kind 收窄后 dsId/dbName/tableName 必然存在，不需要兜底值
type NodeMeta =
    | { kind: 'ds'; dsId: string }
    | { kind: 'db'; dsId: string; dbName: string }
    | { kind: 'table' | 'view'; dsId: string; dbName: string; tableName: string }
    | { kind: 'column'; dsId: string; dbName: string; tableName: string }

type TableMeta = Extract<NodeMeta, { kind: 'table' | 'view' }>

export interface TableTarget {
    dsId: string
    dbName: string
    tableName: string
}

// 供外部刷新：refreshDb 刷新某个库的表列表与列缓存；refreshDs 刷新连接下的库列表（建库后用）
export interface TreeHandle {
    refreshDb: (dsId: string, dbName: string) => void
    refreshDs: (dsId: string) => void
}

interface ObjNode extends DataNode {
    meta: NodeMeta
    text: string
}

// 「添加到对话」的载荷：右键的库/表作为一个 AI 上下文引用（可跨数据源跨库）
export interface ChatCtxTarget {
    dsId: string
    dbName: string
    table: string | null // null = 整库
    view: boolean
    dialect: Dialect
}

interface Props {
    items: DataSource[]
    onCreate: () => void
    onEdit: (ds: DataSource) => void
    onDelete: (id: string) => void
    onGenSQL: (t: TableTarget, kind: SQLKind) => void
    onOpenTable: (t: TableTarget, isView: boolean, view: 'data' | 'cols') => void
    onCreateTable: (t: { dsId: string; dbName: string }) => void
    onRenameTable: (t: TableTarget) => void
    onTruncateTable: (t: TableTarget) => void
    onDropTable: (t: TableTarget, isView: boolean) => void
    onCreateDbUser: (dsId: string) => void
    onAddToChat: (t: ChatCtxTarget) => void
}

const DIALECT_COLOR: Record<Dialect, string> = {mysql: 'blue', postgres: 'geekblue', sqlite: 'green'}

function dsNode(ds: DataSource, loading: boolean): ObjNode {
    return {
        key: `ds:${ds.id}`,
        text: ds.name,
        meta: {kind: 'ds', dsId: ds.id},
        // 未加载子节点前 children 为空，rc-tree 会把节点当叶子（无箭头、双击无效），必须显式声明非叶子
        isLeaf: false,
        title: (
            <span style={{display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden'}}>
                <Tag color={DIALECT_COLOR[ds.type as Dialect] ?? 'default'} style={{marginInlineEnd: 0}}>
                    {DIALECT_LABEL[ds.type as Dialect] ?? ds.type}
                </Tag>
                <span style={{overflow: 'hidden', textOverflow: 'ellipsis'}}>{ds.name}</span>
                {loading && <LoadingOutlined style={{color: 'var(--primary)'}}/>}            </span>
        ),
    }
}

function dbNode(dsId: string, name: string): ObjNode {
    return {
        key: `ds:${dsId}/db:${name}`,
        text: name,
        meta: {kind: 'db', dsId, dbName: name},
        isLeaf: false,
        title: (
            <span>
                <DatabaseOutlined style={{marginRight: 4, color: 'var(--text-3)'}}/>
                {name}
            </span>
        ),
    }
}

function tableNode(dsId: string, dbName: string, t: TableInfo): ObjNode {
    const isView = t.type === 'view'
    const icon = isView
        ? <EyeOutlined style={{marginRight: 4, color: 'var(--text-3)'}}/>
        : <TableOutlined style={{marginRight: 4, color: 'var(--text-3)'}}/>
    const label = <span>{icon}{t.name}</span>
    return {
        key: `ds:${dsId}/db:${dbName}/t:${t.name}`,
        text: t.name,
        meta: {kind: isView ? 'view' : 'table', dsId, dbName, tableName: t.name},
        isLeaf: false,
        title: t.comment ? <Tooltip title={t.comment}>{label}</Tooltip> : label,
    }
}

function columnNode(m: TableMeta, key: string, c: ColumnInfo): ObjNode {
    return {
        key: `${key}/c:${c.name}`,
        text: c.name,
        isLeaf: true,
        meta: {kind: 'column', dsId: m.dsId, dbName: m.dbName, tableName: m.tableName},
        title: (
            <span
                style={{display: 'inline-flex', alignItems: 'center', gap: 6}}
                title={`${c.name} ${c.type}`}
            >
                {c.key === 'PRI' && <Tag color="gold" style={{marginInlineEnd: 0}}>PK</Tag>}
                <span>{c.name}</span>
                <span style={{color: 'var(--text-3)', fontSize: 12}}>{c.type}</span>
            </span>
        ),
    }
}

// 只过滤已加载的节点；命中节点的整棵子树保留
function filterNodes(nodes: ObjNode[], lower: string): ObjNode[] {
    const out: ObjNode[] = []
    for (const n of nodes) {
        const kids = n.children ? filterNodes(n.children as ObjNode[], lower) : undefined
        if (n.text.toLowerCase().includes(lower)) {
            out.push(n)
        } else if (kids && kids.length > 0) {
            out.push({...n, children: kids})
        }
    }
    return out
}

// 递归挂载子节点：childrenMap 里每一层的子节点都要接到树上，
// 只挂根层的话第二层起永远显示不出内容
function attachChildren(n: ObjNode, childrenMap: Record<string, ObjNode[]>): ObjNode {
    const kids = childrenMap[String(n.key)]
    const out: ObjNode = {...n}
    if (kids) {
        out.children = kids.map(k => attachChildren(k, childrenMap))
    }
    return out
}

// memo：拖拽侧栏宽度变化会重渲染 App，树本身与宽度无关，跳过整棵树的重渲染
const ObjectTree = memo(forwardRef<TreeHandle, Props>(function ObjectTree(
    {items, onCreate, onEdit, onDelete, onGenSQL, onOpenTable, onCreateTable, onRenameTable, onTruncateTable, onDropTable, onCreateDbUser, onAddToChat},
    ref,
) {
    const {message, modal} = AntApp.useApp()
    const [childrenMap, setChildrenMap] = useState<Record<string, ObjNode[]>>({})
    const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({})
    const [expandedKeys, setExpandedKeys] = useState<string[]>([])
    const [search, setSearch] = useState('')
    const [menuState, setMenuState] = useState<{x: number; y: number; node: ObjNode} | null>(null)

    // 右键菜单是受控 Dropdown + trigger=[]，这种组合 rc-dropdown 不注册外部点击监听，
    // 点菜单外不会触发 onOpenChange(false)，这里自己补上。
    // 判断「点在菜单内」必须同时匹配子菜单弹层（.ant-dropdown-menu-submenu-popup 是独立
    // portal，不在 .ant-dropdown 里）——之前只匹配后者，点子菜单项（如生成 SQL）的 mousedown
    // 先把菜单关了，click 落在已卸载元素上，onClick 永远不触发（表现为子菜单项全部无效）
    useEffect(() => {
        if (menuState === null) return
        const onDown = (e: globalThis.MouseEvent) => {
            const t = e.target as HTMLElement | null
            if (t && t.closest('.ant-dropdown, .ant-dropdown-menu-submenu-popup')) return
            setMenuState(null)
        }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
    }, [menuState])

    function setLoading(key: string, v: boolean) {
        setLoadingMap(prev => ({...prev, [key]: v}))
    }

    // 外部触发刷新某库：重新加载表列表，同时作废该库下所有表的列缓存（结构可能已变）
    useImperativeHandle(ref, () => ({
        refreshDb(dsId: string, dbName: string) {
            const key = `ds:${dsId}/db:${dbName}`
            setExpandedKeys(prev => Array.from(new Set([...prev, key])))
            setChildrenMap(prev => {
                const next: Record<string, ObjNode[]> = {}
                for (const k of Object.keys(prev)) {
                    if (!k.startsWith(`${key}/t:`)) next[k] = prev[k]
                }
                return next
            })
            void loadChildren({kind: 'db', dsId, dbName}, key)
        },
        // 外部触发刷新连接：重新加载库列表，并作废全部库的表/列缓存（可能建了新库）
        refreshDs(dsId: string) {
            const key = `ds:${dsId}`
            setExpandedKeys(prev => Array.from(new Set([...prev, key])))
            setChildrenMap(prev => {
                const next: Record<string, ObjNode[]> = {}
                for (const k of Object.keys(prev)) {
                    if (!k.startsWith(`${key}/db:`)) next[k] = prev[k]
                }
                return next
            })
            void loadChildren({kind: 'ds', dsId}, key)
        },
    }), [])

    async function loadChildren(m: NodeMeta, key: string) {
        if (m.kind === 'column') return
        setLoading(key, true)
        try {
            let nodes: ObjNode[] = []
            if (m.kind === 'ds') {
                const dbs = await api.listDatabases(m.dsId)
                nodes = dbs.map(name => dbNode(m.dsId, name))
            } else if (m.kind === 'db') {
                const tables = await api.listTables(m.dsId, m.dbName)
                nodes = tables.map(t => tableNode(m.dsId, m.dbName, t))
            } else {
                const cols = await api.listColumns(m.dsId, m.dbName, m.tableName)
                nodes = cols.map(c => columnNode(m, key, c))
            }
            setChildrenMap(prev => ({...prev, [key]: nodes}))
            // SQLite 单库自动下钻到表一级，省一次点击
            if (m.kind === 'ds' && nodes.length === 1
                && items.find(ds => ds.id === m.dsId)?.type === 'sqlite') {
                const childKey = String(nodes[0].key)
                setExpandedKeys(prev => Array.from(new Set([...prev, key, childKey])))
                void loadChildren(nodes[0].meta, childKey)
            }
        } catch (e) {
            message.error(errMsg(e))
            void writeClientLog(`对象树加载失败 [${key}] ${errMsg(e)}`)
        } finally {
            setLoading(key, false)
        }
    }

    function handleExpand(keys: Key[], info: {expanded: boolean; node: EventDataNode<ObjNode>}) {
        setExpandedKeys(keys.map(String))
        if (info.expanded) {
            const node = info.node as unknown as ObjNode
            const key = String(node.key)
            if (node.meta.kind !== 'column' && childrenMap[key] === undefined) {
                void loadChildren(node.meta, key)
            }
        }
    }

    const genLabels: Record<SQLKind, string> = {
        select: 'SELECT 查询',
        insert: 'INSERT 插入',
        update: 'UPDATE 更新',
        delete: 'DELETE 删除',
    }

    function menuItemsFor(n: ObjNode): MenuProps['items'] {
        const menu: NonNullable<MenuProps['items']> = []
        if (n.meta.kind === 'ds') {
            // 建库/建用户/授权是 MySQL 概念，SQLite 连接不显示该入口
            if (items.find(d => d.id === n.meta.dsId)?.type === 'mysql') {
                menu.push({key: 'newdbuser', label: '新建库与用户…', icon: <PlusOutlined/>})
            }
            menu.push({key: 'edit', label: '编辑连接', icon: <EditOutlined/>})
            menu.push({key: 'delete', label: '删除连接', icon: <DeleteOutlined/>, danger: true})
        }
        if (n.meta.kind === 'db') {
            menu.push({key: 'tochat', label: '添加到对话', icon: <CommentOutlined/>})
            menu.push({key: 'newtable', label: '新建表', icon: <PlusOutlined/>})
        }
        if (n.meta.kind === 'table' || n.meta.kind === 'view') {
            const isView = n.meta.kind === 'view'
            menu.push({key: 'tochat', label: '添加到对话', icon: <CommentOutlined/>})
            menu.push({key: 'open', label: isView ? '打开视图' : '打开表', icon: <FolderOpenOutlined/>})
            if (!isView) {
                menu.push({key: 'design', label: '设计表', icon: <ProfileOutlined/>})
            }
            // 视图只能 SELECT，其余模板对视图无意义
            const kinds: SQLKind[] = isView ? ['select'] : ['select', 'insert', 'update', 'delete']
            menu.push({
                key: 'gen',
                label: '生成 SQL',
                icon: <CodeOutlined/>,
                children: kinds.map(k => ({key: `gen:${k}`, label: genLabels[k]})),
            })
            if (!isView) {
                menu.push({key: 'rename', label: '重命名', icon: <EditOutlined/>})
                menu.push({key: 'truncate', label: '清空数据', icon: <ClearOutlined/>})
            }
            menu.push({key: 'drop', label: isView ? '删除视图' : '删除表', icon: <DeleteOutlined/>, danger: true})
        }
        if (n.meta.kind !== 'column') {
            menu.push({key: 'refresh', label: '刷新', icon: <ReloadOutlined/>})
        }
        return menu
    }

    function handleMenuAction(action: string, n: ObjNode) {
        setMenuState(null)
        if (action.startsWith('gen:')) {
            const m = n.meta
            if (m.kind === 'table' || m.kind === 'view') {
                void writeClientLog(`[gen-sql] 菜单点击 kind=${action.slice(4)} ds=${m.dsId} db=${m.dbName} table=${m.tableName}`)
                onGenSQL(m, action.slice(4) as SQLKind)
            }
            return
        }
        const m = n.meta
        switch (action) {
            case 'edit': {
                const ds = items.find(d => d.id === m.dsId)
                if (ds) onEdit(ds)
                break
            }
            case 'delete': {
                const ds = items.find(d => d.id === m.dsId)
                if (!ds) return
                modal.confirm({
                    title: `删除数据源「${ds.name}」？`,
                    content: '仅删除本工具中的连接配置，不影响数据库本身',
                    okText: '删除',
                    okButtonProps: {danger: true},
                    cancelText: '取消',
                    onOk: () => onDelete(ds.id),
                })
                break
            }
            case 'refresh': {
                const key = String(n.key)
                setExpandedKeys(prev => Array.from(new Set([...prev, key])))
                void loadChildren(m, key)
                break
            }
            case 'newtable':
                if (m.kind === 'db') onCreateTable(m)
                break
            case 'tochat': {
                const dialect = toDialect(items.find(d => d.id === m.dsId)?.type)
                if (m.kind === 'db') {
                    onAddToChat({dsId: m.dsId, dbName: m.dbName, table: null, view: false, dialect})
                } else if (m.kind === 'table' || m.kind === 'view') {
                    onAddToChat({dsId: m.dsId, dbName: m.dbName, table: m.tableName, view: m.kind === 'view', dialect})
                }
                break
            }
            case 'newdbuser':
                if (m.kind === 'ds') onCreateDbUser(m.dsId)
                break
            case 'open':
                if (m.kind === 'table' || m.kind === 'view') onOpenTable(m, m.kind === 'view', 'data')
                break
            case 'design':
                if (m.kind === 'table') onOpenTable(m, false, 'cols')
                break
            case 'rename':
                if (m.kind === 'table') onRenameTable(m)
                break
            case 'truncate':
                if (m.kind === 'table') onTruncateTable(m)
                break
            case 'drop':
                if (m.kind === 'table' || m.kind === 'view') onDropTable(m, m.kind === 'view')
                break
        }
    }

    const treeData = useMemo(() => items.map(ds =>
        attachChildren(dsNode(ds, loadingMap[`ds:${ds.id}`] === true), childrenMap),
    ), [items, childrenMap, loadingMap])

    const filtered = useMemo(
        () => search ? filterNodes(treeData, search.trim().toLowerCase()) : treeData,
        [treeData, search],
    )

    return (
        <div style={{userSelect: 'none'}}>
            <Button type="primary" block icon={<PlusOutlined/>} onClick={onCreate}>
                新建数据源
            </Button>
            <Input
                allowClear
                style={{margin: '8px 0'}}
                placeholder="过滤已加载的节点"
                prefix={<SearchOutlined style={{color: 'var(--text-3)'}}/>}
                value={search}
                onChange={e => setSearch(e.target.value)}
            />
            {items.length === 0 ? (
                <Empty style={{marginTop: 48}} description="暂无数据源"/>
            ) : (
                <Tree.DirectoryTree
                    treeData={filtered}
                    expandedKeys={expandedKeys}
                    onExpand={handleExpand}
                    expandAction="doubleClick"
                    onDoubleClick={(_, node) => {
                        // 桌面惯例：双击表/视图 = 打开数据页签；ds/库 双击仍是展开（expandAction）
                        const n = node as unknown as ObjNode
                        if (n.meta.kind === 'table' || n.meta.kind === 'view') {
                            onOpenTable(n.meta, n.meta.kind === 'view', 'data')
                        }
                    }}
                    onRightClick={({event, node}) => {
                        const e = event as MouseEvent
                        setMenuState({x: e.clientX, y: e.clientY, node: node as unknown as ObjNode})
                    }}
                    blockNode
                />
            )}
            <Dropdown
                open={menuState !== null}
                trigger={[]}
                menu={{
                    items: menuState ? menuItemsFor(menuState.node) : [],
                    onClick: ({key}) => {
                        void writeClientLog(`[menu] onClick key=${String(key)} menuState=${menuState === null ? 'null' : menuState.node.meta.kind}`)
                        if (menuState) handleMenuAction(String(key), menuState.node)
                    },
                }}
                overlayStyle={menuState
                    ? {position: 'fixed', left: menuState.x, top: menuState.y, zIndex: 1000}
                    : undefined}
                onOpenChange={open => {
                    if (!open) setMenuState(null)
                }}
            >
                <div/>
            </Dropdown>
        </div>
    )
}))

export default ObjectTree
