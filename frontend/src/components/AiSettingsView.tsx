import {useEffect, useState} from 'react'
import {
    App as AntApp,
    AutoComplete,
    Button,
    Divider,
    Empty,
    Input,
    Modal,
    Select,
    Spin,
    Switch,
    Tag,
    Typography,
} from 'antd'
import {ApiOutlined, CheckOutlined, DeleteOutlined, EditOutlined, PlusOutlined} from '@ant-design/icons'
import {api, errMsg, AiConfig, AiSkill, ProviderInfo} from '../api'

// AI 设置专用页（中心页签，取代原设置弹窗）：左侧供应商列表，右侧该供应商的
// Key / 模型 / 思考模式配置；下方是技能管理。每家供应商独立保存 Key 和模型，
// 切换「当前供应商」即时生效，不用重填 Key。
export default function AiSettingsView() {
    const {message, modal} = AntApp.useApp()
    const [cfg, setCfg] = useState<AiConfig | null>(null)
    const [selId, setSelId] = useState('')
    // 选中供应商的编辑草稿；apiKey 是「本次输入」，留空 = 沿用已保存的 Key
    const [model, setModel] = useState('')
    const [apiKey, setApiKey] = useState('')
    const [thinking, setThinking] = useState(true)
    const [saving, setSaving] = useState(false)
    const [testing, setTesting] = useState(false)
    // 自定义模型标签（立即落盘，不随表单草稿；显隐始终来自落盘数据）
    const [tags, setTags] = useState<string[]>([])
    // 技能编辑器（null = 关闭；id 空 = 新增）
    const [skills, setSkills] = useState<AiSkill[]>([])
    const [editName, setEditName] = useState('')
    const [editContent, setEditContent] = useState('')
    const [editId, setEditId] = useState<string | null>(null)

    const cur = cfg?.providers.find(p => p.id === selId)

    function fill(p: ProviderInfo) {
        setSelId(p.id)
        setModel(p.model)
        setThinking(p.thinkingOn)
        setApiKey('')
        setTags(p.customModels)
    }

    async function reload(keepDraft: boolean) {
        const c = await api.getAiConfig()
        setCfg(c)
        const p = c.providers.find(x => x.id === selId)
        if (p) {
            setTags(p.customModels)
            if (!keepDraft) {
                setModel(p.model)
                setThinking(p.thinkingOn)
                setApiKey('')
            }
        }
    }

    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        void (async () => {
            try {
                const c = await api.getAiConfig()
                setCfg(c)
                const first = c.providers.find(p => p.id === c.active)
                fill(first !== undefined ? first : c.providers[0])
            } catch (e) {
                message.error(errMsg(e))
            }
        })()
        api.listSkills().then(setSkills).catch(e => message.error(errMsg(e)))
    }, [])

    async function save() {
        if (!cur) return
        if (!model.trim()) {
            message.warning('模型名不能为空，可从常用模型里选或手填')
            return
        }
        setSaving(true)
        try {
            await api.saveAiProvider(cur.id, model.trim(), thinking, apiKey.trim())
            message.success('已保存')
            await reload(true)
            setApiKey('')
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setSaving(false)
        }
    }

    // 连通性测试：优先用输入框里的 Key（还没保存也能测），留空则用已保存的
    async function test() {
        if (!cur) return
        if (!apiKey.trim() && !cur.hasKey) {
            message.warning('先填写 API Key')
            return
        }
        setTesting(true)
        try {
            await api.testAiProvider(cur.id, apiKey.trim())
            message.success('连接成功，Key 有效')
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setTesting(false)
        }
    }

    async function useActive() {
        if (!cur) return
        try {
            await api.useAiProvider(cur.id)
            message.success(`已切换到 ${cur.name}`)
            await reload(true)
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    // 自定义模型标签框：回车/逗号即添加、× 即删除，立即落盘，不影响当前选用。
    // 先乐观更新本地标签，任何失败都 toast 并以落盘数据回滚显示
    function onTagsChange(next: string[]) {
        if (!cur) return
        const before = cur.customModels
        setTags(next)
        void (async () => {
            try {
                for (const m of next.filter(x => !before.includes(x))) {
                    await api.addAiProviderModel(cur.id, m)
                }
                for (const m of before.filter(x => !next.includes(x))) {
                    await api.deleteAiProviderModel(cur.id, m)
                }
            } catch (e) {
                message.error(errMsg(e))
            }
            await reload(true)
        })()
    }

    function openSkill(sk: AiSkill | null) {
        setEditId(sk ? sk.id : '')
        setEditName(sk?.name ?? '')
        setEditContent(sk?.content ?? '')
    }

    async function saveSkill() {
        if (!editName.trim() || !editContent.trim()) {
            message.warning('技能名称和内容都要填')
            return
        }
        try {
            const saved = await api.saveSkill(new AiSkill({
                // 时间字段不传：后端 SaveSkill 自己填（空字符串过 JSON 桥会炸 time.Time 的解析）
                id: editId ?? '', name: editName.trim(), content: editContent.trim(),
            }))
            setSkills(prev => {
                const found = prev.some(x => x.id === saved.id)
                return found ? prev.map(x => x.id === saved.id ? saved : x) : [...prev, saved]
            })
            setEditId(null)
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    function delSkill(sk: AiSkill) {
        modal.confirm({
            title: `删除技能「${sk.name}」？`,
            okText: '删除',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: async () => {
                try {
                    await api.deleteSkill(sk.id)
                    setSkills(prev => prev.filter(x => x.id !== sk.id))
                } catch (e) {
                    message.error(errMsg(e))
                }
            },
        })
    }

    if (!cfg) {
        return <div style={{height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center'}}>
            <Spin/>
        </div>
    }

    return (
        <div style={{height: '100%', display: 'flex', overflow: 'hidden'}}>
            <aside className="ai-prv-list">
                <Typography.Text type="secondary" style={{fontSize: 12, padding: '4px 10px 8px'}}>供应商</Typography.Text>
                {cfg.providers.map(p => (
                    <button key={p.id} type="button"
                            className={'ai-prv' + (p.id === selId ? ' ai-prv-on' : '')}
                            onClick={() => fill(p)}>
                        <span className="ai-prv-name">{p.name}</span>
                        <span className="ai-prv-sub">{p.model || '未配置模型'}</span>
                        <span className="ai-prv-flag">
                            {cfg.active === p.id
                                ? <Tag bordered={false} color="processing">使用中</Tag>
                                : p.hasKey && p.model
                                    ? <Tag bordered={false} icon={<CheckOutlined/>} style={{color: 'var(--ok)'}}>已就绪</Tag>
                                    : <Tag bordered={false}>未配置</Tag>}
                        </span>
                    </button>
                ))}
            </aside>
            <div style={{flex: 1, minWidth: 0, overflowY: 'auto', padding: '16px 24px 24px'}}>
                {cur && (
                    <div style={{maxWidth: 560}}>
                        <Typography.Title level={5} style={{marginTop: 0}}>{cur.name}</Typography.Title>
                        <Typography.Paragraph type="secondary" style={{fontSize: 12, marginTop: -4}}>
                            端点 {cur.baseUrl} · API Key 在 {cur.keyUrl} 申请，本地加密存储
                        </Typography.Paragraph>
                        <div style={{display: 'flex', flexDirection: 'column', gap: 12, margin: '12px 0 16px'}}>
                            <div>
                                <Typography.Text type="secondary">API Key</Typography.Text>
                                <Input.Password
                                    value={apiKey}
                                    onChange={e => setApiKey(e.target.value)}
                                    placeholder={cur.hasKey ? '已保存（留空沿用）' : `在 ${cur.keyUrl} 申请`}
                                />
                            </div>
                            <div>
                                <Typography.Text type="secondary">模型（可下拉选择，也可直接填写新模型名）</Typography.Text>
                                <AutoComplete
                                    style={{width: '100%'}}
                                    value={model}
                                    onChange={setModel}
                                    options={[
                                        {label: '常用', options: cur.models.map(m => ({value: m}))},
                                        ...(cur.customModels.length > 0
                                            ? [{label: '自定义', options: cur.customModels.map(m => ({value: m}))}]
                                            : []),
                                    ]}
                                    placeholder="例如常用模型里的任一个"
                                />
                            </div>
                            <div>
                                <Typography.Text type="secondary">
                                    自定义模型（输入模型名按回车或逗号添加，× 删除——内置列表没跟上供应商上新时，先加进来再到上面选用）
                                </Typography.Text>
                                <Select
                                    mode="tags"
                                    style={{width: '100%'}}
                                    value={tags}
                                    onChange={onTagsChange}
                                    open={false}
                                    suffixIcon={null}
                                    tokenSeparators={[',', '\n']}
                                    placeholder="例如 glm-5.4-preview"
                                />
                            </div>
                            {cur.thinking && (
                                <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
                                    <Switch checked={thinking} onChange={setThinking}/>
                                    <span>思考模式（先输出思考过程再回答，更慢更准）</span>
                                </div>
                            )}
                        </div>
                        <div style={{display: 'flex', gap: 8}}>
                            <Button icon={<ApiOutlined/>} loading={testing} onClick={() => void test()}>测试连接</Button>
                            <Button type="primary" loading={saving} onClick={() => void save()}>保存</Button>
                            {cfg.active !== cur.id && (
                                <Button onClick={() => void useActive()}>设为当前</Button>
                            )}
                        </div>
                    </div>
                )}
                <Divider style={{margin: '20px 0'}}/>
                <div style={{maxWidth: 560}}>
                    <Typography.Title level={5} style={{marginTop: 0}}>技能</Typography.Title>
                    <Typography.Paragraph type="secondary" style={{fontSize: 12, marginTop: -4, marginBottom: 8}}>
                        技能是一段可复用的提示词，发送对话时会自动全部注入给 AI。
                    </Typography.Paragraph>
                    <Button icon={<PlusOutlined/>} onClick={() => openSkill(null)} style={{marginBottom: 8}}>新增技能</Button>
                    {skills.length === 0 ? (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有技能"/>
                    ) : skills.map(sk => (
                        <div key={sk.id}
                             style={{display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--hairline)'}}>
                            <div style={{flex: 1, minWidth: 0}}>
                                <Typography.Text strong>{sk.name}</Typography.Text>
                                <Typography.Paragraph type="secondary" ellipsis={{rows: 1}} style={{marginBottom: 0}}>
                                    {sk.content}
                                </Typography.Paragraph>
                            </div>
                            <Button size="small" icon={<EditOutlined/>} onClick={() => openSkill(sk)}/>
                            <Button size="small" danger icon={<DeleteOutlined/>} onClick={() => delSkill(sk)}/>
                        </div>
                    ))}
                </div>
            </div>
            <Modal
                open={editId !== null}
                title={editId ? '编辑技能' : '新增技能'}
                okText="保存"
                cancelText="取消"
                onCancel={() => setEditId(null)}
                onOk={() => void saveSkill()}
            >
                <Typography.Text type="secondary">名称</Typography.Text>
                <Input
                    value={editName}
                    autoFocus
                    onChange={e => setEditName(e.target.value)}
                    style={{marginBottom: 8}}
                    placeholder="例如：SQL 优化顾问"
                />
                <Typography.Text type="secondary">提示词内容</Typography.Text>
                <Input.TextArea
                    rows={8}
                    value={editContent}
                    onChange={e => setEditContent(e.target.value)}
                    placeholder={'例如：生成 SQL 时先分析可用的索引，再给出带注释的语句；\n涉及写操作时提醒用户先备份。'}
                />
            </Modal>
        </div>
    )
}
