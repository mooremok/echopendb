import {useEffect, useState} from 'react'
import {Button, Form, Input, InputNumber, Modal, Radio, App} from 'antd'
import {FolderOpenOutlined} from '@ant-design/icons'
import {api, DataSource, datasource, errMsg} from '../api'
import type {Dialect} from '../sqlTemplates'

interface Props {
    open: boolean
    // null = 新建；有值 = 编辑（密码留空表示沿用旧密码）
    initial: DataSource | null
    onCancel: () => void
    onSaved: () => void
}

// 各类型的默认端口：切换类型时若端口还停在另一个类型的默认值上，跟着换过来
const DEFAULT_PORT: Partial<Record<Dialect, number>> = {mysql: 3306, postgres: 5432}

export default function DataSourceModal({open, initial, onCancel, onSaved}: Props) {
    const [form] = Form.useForm()
    const {message} = App.useApp()
    const [testing, setTesting] = useState(false)
    const [saving, setSaving] = useState(false)
    const editing = initial !== null
    const connType = Form.useWatch('type', form) as Dialect | undefined

    useEffect(() => {
        if (!open) return
        if (initial) {
            form.setFieldsValue(initial)
        } else {
            form.resetFields()
            form.setFieldsValue({type: 'mysql', port: 3306})
        }
    }, [open, initial, form])

    // 类型切换：端口停在另一网络类型的默认端口上才自动换，用户手填过的端口不动
    function handleTypeChange(t: Dialect) {
        if (t === 'sqlite') return
        const port = form.getFieldValue('port') as number | undefined
        if (port === undefined || port === 3306 || port === 5432) {
            form.setFieldValue('port', DEFAULT_PORT[t])
        }
    }

    async function handleTest() {
        const values = await form.validateFields()
        setTesting(true)
        try {
            await api.testDataSource(buildPayload(values, initial))
            message.success('连接成功')
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setTesting(false)
        }
    }

    async function handleSave() {
        const values = await form.validateFields()
        setSaving(true)
        try {
            await api.saveDataSource(buildPayload(values, initial))
            message.success('已保存')
            onSaved()
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setSaving(false)
        }
    }

    const isNetDb = connType === 'mysql' || connType === 'postgres'

    return (
        <Modal
            title={editing ? '编辑数据源' : '新建数据源'}
            open={open}
            onCancel={onCancel}
            onOk={handleSave}
            okText="保存"
            cancelText="取消"
            okButtonProps={{loading: saving}}
            destroyOnHidden
        >
            <Form form={form} layout="vertical">
                <Form.Item name="name" label="名称" rules={[{required: true, message: '请输入名称'}]}>
                    <Input placeholder="如：本地测试库"/>
                </Form.Item>
                <Form.Item name="type" label="类型" rules={[{required: true}]}>
                    <Radio.Group optionType="button" onChange={e => handleTypeChange(e.target.value as Dialect)}>
                        <Radio.Button value="mysql">MySQL</Radio.Button>
                        <Radio.Button value="postgres">PostgreSQL</Radio.Button>
                        <Radio.Button value="sqlite">SQLite</Radio.Button>
                    </Radio.Group>
                </Form.Item>
                {isNetDb && (
                    <>
                        <Form.Item name="host" label="主机" rules={[{required: true, message: '请输入主机'}]}>
                            <Input placeholder="如：127.0.0.1"/>
                        </Form.Item>
                        <Form.Item name="port" label="端口" rules={[{required: true, message: '请输入端口'}]}>
                            <InputNumber min={1} max={65535} style={{width: '100%'}}/>
                        </Form.Item>
                        <Form.Item name="user" label="用户名" rules={[{required: true, message: '请输入用户名'}]}>
                            <Input/>
                        </Form.Item>
                        <Form.Item
                            name="password"
                            label="密码"
                            extra={editing && initial?.hasPassword ? '留空表示不修改已保存的密码' : undefined}
                        >
                            <Input.Password autoComplete="new-password"/>
                        </Form.Item>
                        <Form.Item
                            name="database"
                            label="默认数据库（可选）"
                            extra={connType === 'postgres' ? '未填时连接到 postgres 库；对象树浏览的是该库下的 schema' : undefined}
                        >
                            <Input/>
                        </Form.Item>
                    </>
                )}
                {connType === 'sqlite' && (
                    <Form.Item name="path" label="数据库文件" rules={[{required: true, message: '请选择或输入文件路径'}]}>
                        <Input
                            placeholder="如：D:\data\app.db"
                            addonAfter={
                                <Button
                                    type="text"
                                    size="small"
                                    icon={<FolderOpenOutlined/>}
                                    onClick={async () => {
                                        try {
                                            const p = await api.pickSQLiteFile()
                                            if (p !== '') {
                                                form.setFieldValue('path', p)
                                            }
                                        } catch (e) {
                                            message.error(errMsg(e))
                                        }
                                    }}
                                />
                            }
                        />
                    </Form.Item>
                )}
            </Form>
            <Button style={{width: '100%'}} onClick={handleTest} loading={testing}>
                测试连接
            </Button>
        </Modal>
    )
}

// 表单值 → 后端模型；编辑时携带原 ID（密码留空由后端沿用旧值）
function buildPayload(values: Record<string, unknown>, initial: DataSource | null): DataSource {
    return datasource.DataSource.createFrom({
        ...values,
        id: initial?.id ?? '',
        hasPassword: false,
    })
}
