import {useEffect, useState} from 'react'
import {
    App as AntApp,
    AutoComplete,
    Button,
    Empty,
    Input,
    Modal,
    Select,
    Switch,
    Tabs,
    Typography,
} from 'antd'
import {DeleteOutlined, EditOutlined, PlusOutlined} from '@ant-design/icons'
import {api, errMsg, AiSettings, AiSkill} from '../api'

// 渠道与模型建议项（AI 面板与设置弹窗共用）；DeepSeek 出新模型时直接手填即可
export const PROVIDER_OPTIONS = [{value: 'deepseek', label: 'DeepSeek'}]
export const MODEL_OPTIONS = ['deepseek-v4-flash', 'deepseek-v4-pro']

interface Props {
    open: boolean
    // 任何关闭（保存或取消）都会触发：技能的增删改是即时生效的，父组件统一重载
    onClose: () => void
}

// AI 设置弹窗：模型 / 技能 两个页签，技能对话时自动注入
export default function AiSettingsModal({open, onClose}: Props) {
    const {message, modal} = AntApp.useApp()
    const [provider, setProvider] = useState('deepseek')
    const [model, setModel] = useState('')
    const [apiKey, setApiKey] = useState('')
    const [thinking, setThinking] = useState(true)
    const [hasKey, setHasKey] = useState(false)
    const [skills, setSkills] = useState<AiSkill[]>([])
    const [saving, setSaving] = useState(false)
    // 技能编辑器（null = 关闭；id 空 = 新增）
    const [editName, setEditName] = useState('')
    const [editContent, setEditContent] = useState('')
    const [editId, setEditId] = useState<string | null>(null)

    useEffect(() => {
        if (!open) return
        api.getAiSettings().then(s => {
            setProvider(s.provider || 'deepseek')
            setModel(s.model)
            setThinking(s.thinking)
            setHasKey(s.hasKey)
            setApiKey('')
        }).catch(e => message.error(errMsg(e)))
        api.listSkills().then(setSkills).catch(e => message.error(errMsg(e)))
    }, [open, message])

    async function save() {
        if (!model.trim()) {
            message.warning('模型名不能为空')
            return
        }
        setSaving(true)
        try {
            await api.saveAiSettings(new AiSettings({provider, model: model.trim(), thinking}), apiKey.trim())
            message.success('已保存')
            onClose()
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setSaving(false)
        }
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
                id: editId ?? '', name: editName.trim(), content: editContent.trim(), updatedAt: '',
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

    return (
        <Modal
            open={open}
            title="AI 设置"
            width={560}
            okText="保存"
            cancelText="关闭"
            confirmLoading={saving}
            onOk={() => void save()}
            onCancel={onClose}
        >
            <Tabs
                defaultActiveKey="model"
                items={[
                    {
                        key: 'model',
                        label: '模型',
                        children: (
                            <div style={{display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4}}>
                                <div>
                                    <Typography.Text type="secondary">供应商</Typography.Text>
                                    <Select
                                        style={{width: '100%'}}
                                        value={provider}
                                        onChange={setProvider}
                                        options={PROVIDER_OPTIONS}
                                    />
                                </div>
                                <div>
                                    <Typography.Text type="secondary">模型（可下拉选择，也可直接填写新模型名）</Typography.Text>
                                    <AutoComplete
                                        style={{width: '100%'}}
                                        value={model}
                                        onChange={setModel}
                                        placeholder="deepseek-v4-flash"
                                        options={MODEL_OPTIONS.map(m => ({value: m}))}
                                    />
                                </div>
                                <div>
                                    <Typography.Text type="secondary">API Key</Typography.Text>
                                    <Input.Password
                                        value={apiKey}
                                        onChange={e => setApiKey(e.target.value)}
                                        placeholder={hasKey ? '已保存（留空沿用）' : '在 DeepSeek 开放平台申请，本地加密存储'}
                                    />
                                </div>
                                <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
                                    <Switch checked={thinking} onChange={setThinking}/>
                                    <span>思考模式（先输出思考过程再回答，更慢更准）</span>
                                </div>
                            </div>
                        ),
                    },
                    {
                        key: 'skills',
                        label: `技能（${skills.length}）`,
                        children: (
                            <div style={{paddingTop: 4}}>
                                <Typography.Paragraph type="secondary" style={{marginBottom: 8}}>
                                    技能是一段可复用的提示词，发送对话时会自动全部注入给 AI。
                                </Typography.Paragraph>
                                <Button icon={<PlusOutlined/>} onClick={() => openSkill(null)} style={{marginBottom: 8}}>
                                    新增技能
                                </Button>
                                {skills.length === 0 ? (
                                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有技能"/>
                                ) : skills.map(sk => (
                                    <div key={sk.id}
                                         style={{display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border)'}}>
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
                        ),
                    },
                ]}
            />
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
        </Modal>
    )
}
