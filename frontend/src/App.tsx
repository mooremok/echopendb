import {Layout, Typography} from 'antd'
import {DatabaseOutlined, RobotOutlined} from '@ant-design/icons'

const {Sider, Content} = Layout

// 阶段 0 骨架：左对象树 / 中工作区 / 右 AI 面板，均为占位，后续阶段逐个替换
export default function App() {
    return (
        <Layout style={{height: '100vh'}}>
            <Sider width={260} theme="light" style={{borderRight: '1px solid #f0f0f0', overflow: 'auto'}}>
                <div style={{padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8}}>
                    <DatabaseOutlined style={{color: '#1677ff'}}/>
                    <Typography.Text strong>EchoOpenDB</Typography.Text>
                </div>
                <Typography.Text type="secondary" style={{padding: '0 16px'}}>
                    对象树（阶段 2 实现）
                </Typography.Text>
            </Sider>
            <Content style={{overflow: 'auto', background: '#fff'}}>
                <Typography.Text type="secondary" style={{padding: 16, display: 'block'}}>
                    工作区（阶段 1 起逐步实现：数据源管理、SQL 工作台、表管理）
                </Typography.Text>
            </Content>
            <Sider width={320} theme="light" style={{borderLeft: '1px solid #f0f0f0', overflow: 'auto'}}>
                <div style={{padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8}}>
                    <RobotOutlined style={{color: '#1677ff'}}/>
                    <Typography.Text strong>AI 助手</Typography.Text>
                </div>
                <Typography.Text type="secondary" style={{padding: '0 16px'}}>
                    AI 面板（阶段 6 实现）
                </Typography.Text>
            </Sider>
        </Layout>
    )
}
