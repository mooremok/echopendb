// 供应商注册表：全部走 OpenAI Chat Completions 兼容协议，客户端一套代码通吃。
// 常用模型只是建议项，前端可手填任意模型名；各家出新模型时改这里即可。
package ai

import "errors"

// Provider 一个可用的 AI 供应商
type Provider struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	BaseURL  string   `json:"baseUrl"`  // 不含 /chat/completions，由客户端拼接
	Models   []string `json:"models"`   // 常用模型建议
	Thinking bool     `json:"thinking"` // 是否支持思考模式开关（请求带 thinking.type 参数）
	KeyURL   string   `json:"keyUrl"`   // API Key 申请地址提示
}

var providers = []Provider{
	{
		ID: "deepseek", Name: "DeepSeek",
		BaseURL: "https://api.deepseek.com",
		Models:  []string{"deepseek-v4-flash", "deepseek-v4-pro"},
		Thinking: true,
		KeyURL:  "platform.deepseek.com",
	},
	{
		ID: "minimax", Name: "MiniMax",
		BaseURL: "https://api.minimaxi.com/v1",
		Models:  []string{"MiniMax-M2.1", "MiniMax-M2.1-highspeed", "MiniMax-M2"},
		KeyURL:  "platform.minimaxi.com",
	},
	{
		ID: "kimi", Name: "Kimi（月之暗面）",
		BaseURL: "https://api.moonshot.cn/v1",
		Models:  []string{"kimi-k3", "kimi-k2.7-code", "kimi-k2.6"},
		KeyURL:  "platform.kimi.com",
	},
	{
		ID: "glm", Name: "智谱 GLM",
		BaseURL: "https://open.bigmodel.cn/api/paas/v4",
		Models:  []string{"glm-5.3", "glm-5", "glm-4.7-flash", "glm-4.6"},
		Thinking: true,
		KeyURL:  "open.bigmodel.cn",
	},
	{
		ID: "bailian", Name: "阿里百炼",
		BaseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		Models:  []string{"qwen3-max", "qwen-plus", "qwen-turbo", "qwen-max"},
		KeyURL:  "bailian.console.aliyun.com",
	},
	{
		ID: "openai", Name: "OpenAI",
		BaseURL: "https://api.openai.com/v1",
		Models:  []string{"gpt-5.6-sol", "gpt-5.6-luna", "gpt-5.5", "gpt-5.3-codex"},
		KeyURL:  "platform.openai.com",
	},
	{
		// Anthropic 官方 OpenAI SDK 兼容层：端点 /v1/chat/completions，Bearer 认证
		ID: "claude", Name: "Claude（Anthropic）",
		BaseURL: "https://api.anthropic.com/v1",
		Models:  []string{"claude-sonnet-5", "claude-opus-4-8", "claude-sonnet-4-6", "claude-opus-4-6"},
		KeyURL:  "console.anthropic.com",
	},
}

// Providers 全部供应商
func Providers() []Provider {
	out := make([]Provider, len(providers))
	copy(out, providers)
	return out
}

// FindProvider 按 ID 取供应商
func FindProvider(id string) (Provider, error) {
	for _, p := range providers {
		if p.ID == id {
			return p, nil
		}
	}
	return Provider{}, errors.New("未知供应商: " + id)
}
