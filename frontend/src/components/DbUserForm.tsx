import {useEffect, useState} from 'react'
import {Alert, App as AntApp, Checkbox, Form, Input, Modal, Radio, Select, Typography} from 'antd'
import {api, CollationInfo, DataSource, ddl, errMsg} from '../api'

interface Props {
    ds: DataSource
    onCancel: () => void
    onCreated: (dsId: string) => void
}

interface FormValues {
    mode: 'new' | 'existing'
    database: string
    charset: string
    collation: string
    user: string
    host: string
    password: string
    privMode: 'readonly' | 'readwrite' | 'custom'
    customPrivs: string[]
    scope: 'db' | 'table'
    table: string
}

// 自定义权限模板可勾选的常见权限（与读写模板有交集，勾出来的即生效）
const PRIV_OPTIONS = [
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES',
    'CREATE VIEW', 'SHOW VIEW', 'CREATE TEMPORARY TABLES', 'LOCK TABLES', 'EXECUTE', 'TRIGGER',
]

// 一键建库/建用户/授权表单（仅 MySQL，入口在对象树连接右键菜单）。
// SQL 在 Go 端生成（internal/ddl），这里只做实时预览与确认执行。
function DbUserForm({ds, onCancel, onCreated}: Props) {
    const {message, modal} = AntApp.useApp()
    const [form] = Form.useForm<FormValues>()
    const [collations, setCollations] = useState<CollationInfo[]>([])
    const [preview, setPreview] = useState('')
    const [previewError, setPreviewError] = useState<string | null>(null)
    const [execError, setExecError] = useState<string | null>(null)
    const [running, setRunning] = useState(false)
    const [dbOptions, setDbOptions] = useState<string[]>([])
    const [tableOptions, setTableOptions] = useState<string[]>([])
    // 表单任意变化时自增，预览 effect 据此重建（buildDbUser 很轻，不需要防抖）
    const [ver, setVer] = useState(0)

    const charsets = Array.from(new Set(collations.map(c => c.charset)))

    // useWatch 必须在组件顶层调用，绝不能放进 filter/map 回调（首渲染空数组 0 次、数据回来 N 次，
    // hook 数量对不上会直接白屏）
    const charset = Form.useWatch('charset', form)
    const mode = Form.useWatch('mode', form)
    const scope = Form.useWatch('scope', form)
    const database = Form.useWatch('database', form)
    const collationOptions = collations.filter(c => c.charset === charset)

    // 已有库模式的库名下拉
    useEffect(() => {
        let alive = true
        api.listDatabases(ds.id).then(dbs => {
            if (alive) setDbOptions(dbs)
        }).catch(e => {
            if (alive) message.error(`获取库列表失败：${errMsg(e)}`)
        })
        return () => {
            alive = false
        }
    }, [ds.id, message])

    // 已有库 + 指定表时加载该库的表名下拉
    useEffect(() => {
        if (mode !== 'existing' || scope !== 'table' || !database) {
            setTableOptions([])
            return
        }
        let alive = true
        api.listTables(ds.id, database).then(ts => {
            if (alive) setTableOptions(ts.map(t => t.name))
        }).catch(e => {
            if (alive) {
                setTableOptions([])
                message.error(`获取表列表失败：${errMsg(e)}`)
            }
        })
        return () => {
            alive = false
        }
    }, [mode, scope, database, ds.id, message])

    function reqOf(v: FormValues): ddl.DbUserRequest {
        return new ddl.DbUserRequest({
            createDb: v.mode === 'new',
            database: v.database?.trim() ?? '',
            charset: v.mode === 'new' ? (v.charset ?? '') : '',
            collation: v.mode === 'new' ? (v.collation ?? '') : '',
            user: v.user?.trim() ?? '',
            host: v.host?.trim() ?? '',
            password: v.password ?? '',
            privMode: v.privMode ?? 'readwrite',
            customPrivs: v.customPrivs ?? [],
            table: v.mode === 'existing' && v.scope === 'table' ? (v.table?.trim() ?? '') : '',
        })
    }

    function handleModeChange() {
        // 两种模式的库名语义不同（新名字 vs 从已有库选），切换时清空避免脏值串场
        form.setFieldsValue({database: '', scope: 'db', table: ''})
        setVer(v => v + 1)
    }

    // 打开即拉取服务端真实的字符集/排序规则列表；失败则下拉为空、预览里不拼字符集，用户可看到
    useEffect(() => {
        let alive = true
        api.listCollations(ds.id).then(list => {
            if (!alive) return
            setCollations(list)
            // 默认选 utf8mb4（不存在则第一个字符集），排序规则跟随该字符集的默认值
            const cs = list.some(c => c.charset === 'utf8mb4') ? 'utf8mb4' : (list[0]?.charset ?? '')
            const def = list.find(c => c.charset === cs && c.default)?.name ?? ''
            form.setFieldsValue({charset: cs, collation: def})
            setVer(v => v + 1)
        }).catch(e => message.error(`获取字符集列表失败：${errMsg(e)}`))
        return () => {
            alive = false
        }
    }, [ds.id, form, message])

    useEffect(() => {
        if (!ds.id) return
        api.buildDbUser(reqOf(form.getFieldsValue())).then(sql => {
            setPreview(sql)
            setPreviewError(null)
        }).catch(e => {
            setPreview('')
            setPreviewError(errMsg(e))
        })
        // reqOf 读的是整个表单当前值，依赖 ver 自增触发
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ver, collations, ds.id, form])

    function handleCharsetChange(cs: string) {
        // 换字符集后排序规则跟随其默认值，避免出现“字符集与排序规则不匹配”的非法组合
        form.setFieldValue('collation', collations.find(c => c.charset === cs && c.default)?.name ?? '')
        setVer(v => v + 1)
    }

    async function handleOk() {
        let v: FormValues
        try {
            v = await form.validateFields()
        } catch {
            return // 校验失败信息已展示在字段上
        }
        setExecError(null)
        // 重新生成而不是复用预览状态，避免预览异步更新滞后导致执行的 SQL 和看到的不一致
        let sql: string
        try {
            sql = await api.buildDbUser(reqOf(v))
        } catch (e) {
            message.error(errMsg(e))
            return
        }
        modal.confirm({
            title: '确认执行？',
            width: 640,
            content: (
                <div>
                    <Typography.Paragraph>将执行以下语句：</Typography.Paragraph>
                    <pre style={{maxHeight: 200, overflow: 'auto', background: '#fafafa', padding: 8}}>{sql}</pre>
                </div>
            ),
            okText: '执行',
            cancelText: '取消',
            onOk: async () => {
                setRunning(true)
                try {
                    // 在连接上不带默认库执行；sqlrun 单条失败即停，错误留在该条结果里
                    const rs = await api.executeSQL(ds.id, '', sql)
                    const bad = rs.find(r => r.error)
                    if (bad) {
                        setExecError(`失败语句：${bad.sql}\n错误：${bad.error}`)
                        return
                    }
                    message.success('执行成功')
                    onCreated(ds.id)
                } catch (e) {
                    message.error(errMsg(e))
                } finally {
                    setRunning(false)
                }
            },
        })
    }

    return (
        <Modal
            open
            title={`新建库与用户 · ${ds.name}`}
            width={760}
            okText="执行"
            cancelText="取消"
            confirmLoading={running}
            onOk={() => void handleOk()}
            onCancel={onCancel}
        >
            <Form
                form={form}
                layout="vertical"
                initialValues={{mode: 'new', privMode: 'readwrite', customPrivs: [], scope: 'db'}}
                onValuesChange={() => setVer(v => v + 1)}
            >
                <Form.Item name="mode" label="库" style={{marginBottom: 8}}>
                    <Radio.Group
                        options={[
                            {value: 'new', label: '新建库'},
                            {value: 'existing', label: '已有库（只建用户并授权）'},
                        ]}
                        onChange={handleModeChange}
                    />
                </Form.Item>
                {mode === 'new' ? (
                    <>
                        <Typography.Text type="secondary">数据库</Typography.Text>
                        <div style={{display: 'flex', gap: 8}}>
                            <Form.Item
                                name="database"
                                label="库名"
                                style={{flex: 1}}
                                rules={[{required: true, message: '请输入库名'}]}
                            >
                                <Input placeholder="如 orders_2026" autoFocus/>
                            </Form.Item>
                            <Form.Item name="charset" label="字符集" style={{width: 160}}>
                                <Select showSearch options={charsets.map(c => ({value: c, label: c}))}
                                        onChange={handleCharsetChange}/>
                            </Form.Item>
                            <Form.Item name="collation" label="排序规则" style={{width: 220}}>
                                <Select showSearch options={collationOptions.map(c => ({
                                    value: c.name, label: c.default ? `${c.name}（默认）` : c.name,
                                }))}/>
                            </Form.Item>
                        </div>
                    </>
                ) : (
                    <>
                        <Typography.Text type="secondary">授权目标库</Typography.Text>
                        <Form.Item
                            name="database"
                            label="库名"
                            style={{marginBottom: 8}}
                            rules={[{required: true, message: '请选择库'}]}
                        >
                            <Select
                                showSearch
                                placeholder="选择已有库"
                                options={dbOptions.map(n => ({value: n, label: n}))}
                            />
                        </Form.Item>
                    </>
                )}

                <Typography.Text type="secondary">
                    用户与授权{mode === 'new' ? '（留空用户名则只建库）' : ''}
                </Typography.Text>
                <div style={{display: 'flex', gap: 8}}>
                    <Form.Item
                        name="user"
                        label="用户名"
                        style={{flex: 1}}
                        dependencies={['mode']}
                        rules={[({getFieldValue}) => ({
                            validator: (_, value: string) => getFieldValue('mode') === 'existing' && !value?.trim()
                                ? Promise.reject(new Error('对已有库授权时用户名必填'))
                                : Promise.resolve(),
                        })]}
                    >
                        <Input autoComplete="off"/>
                    </Form.Item>
                    <Form.Item name="host" label="主机" style={{width: 180}}>
                        <Input placeholder="留空 = %（任意主机）"/>
                    </Form.Item>
                    <Form.Item
                        name="password"
                        label="密码"
                        style={{width: 180}}
                        dependencies={['user']}
                        rules={[({getFieldValue}) => ({
                            validator: (_, value: string) => getFieldValue('user')?.trim() && !value
                                ? Promise.reject(new Error('填写了用户名时密码必填'))
                                : Promise.resolve(),
                        })]}
                    >
                        <Input.Password autoComplete="new-password"/>
                    </Form.Item>
                </div>
                <div style={{display: 'flex', gap: 8, alignItems: 'flex-start'}}>
                    <Form.Item name="privMode" label="权限模板" style={{flex: 1}}>
                        <Radio.Group
                            options={[
                                {value: 'readonly', label: '只读'},
                                {value: 'readwrite', label: '读写'},
                                {value: 'custom', label: '自定义'},
                            ]}
                        />
                    </Form.Item>
                    {/* 新库是空的没有表可指定，「指定表」只对已有库有意义 */}
                    {mode === 'existing' && (
                        <Form.Item name="scope" label="授权范围" style={{flex: 1}}>
                            <Radio.Group
                                options={[
                                    {value: 'db', label: '整库（库.*）'},
                                    {value: 'table', label: '指定表'},
                                ]}
                            />
                        </Form.Item>
                    )}
                    {mode === 'existing' && scope === 'table' && (
                        <Form.Item
                            name="table"
                            label="表"
                            style={{width: 200}}
                            rules={[{required: true, message: '指定表时表名必填'}]}
                        >
                            <Select
                                showSearch
                                placeholder="选择表"
                                options={tableOptions.map(n => ({value: n, label: n}))}
                            />
                        </Form.Item>
                    )}
                </div>
                <Form.Item noStyle dependencies={['privMode']}>
                    {({getFieldValue}) => getFieldValue('privMode') === 'custom' ? (
                        <Form.Item
                            name="customPrivs"
                            label="勾选权限"
                            rules={[({getFieldValue}) => ({
                                validator: (_, value: string[]) => getFieldValue('privMode') === 'custom' && (!value || value.length === 0)
                                    ? Promise.reject(new Error('自定义权限至少勾选一项'))
                                    : Promise.resolve(),
                            })]}
                        >
                            <Checkbox.Group options={PRIV_OPTIONS}/>
                        </Form.Item>
                    ) : null}
                </Form.Item>
            </Form>
            {execError !== null && (
                <Alert type="error" showIcon style={{marginBottom: 8, whiteSpace: 'pre-wrap'}} message={execError}/>
            )}
            <Typography.Text type="secondary">SQL 预览</Typography.Text>
            {previewError !== null ? (
                <Typography.Text type="danger" style={{display: 'block', padding: 4}}>
                    {previewError}
                </Typography.Text>
            ) : (
                <pre style={{background: '#fafafa', padding: 8, maxHeight: 180, overflow: 'auto'}}>{preview}</pre>
            )}
        </Modal>
    )
}

export default DbUserForm
