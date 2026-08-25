// DeepSeek（OpenAI 兼容 chat/completions）流式对话客户端。
package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Message 一轮对话消息（role: system | user | assistant）
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// Chunk 流式增量，经 wails 事件 ai:chunk 推给前端。
// Reasoning 是思考过程增量（思考模式开启时先于正文出现），Delta 是正文增量；
// Done=true 表示本轮结束，Error 非空表示失败。
type Chunk struct {
	CID       string `json:"cid"`
	Reasoning string `json:"reasoning,omitempty"`
	Delta     string `json:"delta,omitempty"`
	Done      bool   `json:"done"`
	Error     string `json:"error,omitempty"`
}

// StreamChat 发起流式对话，每个增量调用一次 onChunk（CID 留给调用层填）。
// baseURL 为供应商的 OpenAI 兼容端点（不含 /chat/completions）；
// thinking=true 时请求携带思考模式开关（仅支持 thinking.type 的供应商传 true）。
// ctx 取消时立即停止并返回 nil（视作正常打断）。
func StreamChat(ctx context.Context, baseURL, apiKey, model string, thinking bool, msgs []Message, onChunk func(Chunk)) error {
	reqBody := map[string]any{
		"model":    model,
		"messages": msgs,
		"stream":   true,
	}
	if thinking {
		reqBody["thinking"] = map[string]string{"type": "enabled"}
	}
	b, err := json.Marshal(reqBody)
	if err != nil {
		return fmt.Errorf("构造请求失败: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/chat/completions", bytes.NewReader(b))
	if err != nil {
		return fmt.Errorf("构造请求失败: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return fmt.Errorf("请求 DeepSeek 失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return fmt.Errorf("DeepSeek 返回 %d: %s", resp.StatusCode, errMessage(msg))
	}

	sc := bufio.NewScanner(resp.Body)
	// 单条 SSE data 行可能很长（大段 delta），默认 64KB 上限不够
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		data, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			return nil
		}
		var ev struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if json.Unmarshal([]byte(data), &ev) != nil || len(ev.Choices) == 0 {
			continue
		}
		d := ev.Choices[0].Delta
		if d.ReasoningContent != "" {
			onChunk(Chunk{Reasoning: d.ReasoningContent})
		}
		if d.Content != "" {
			onChunk(Chunk{Delta: d.Content})
		}
	}
	if err := sc.Err(); err != nil && ctx.Err() == nil {
		return fmt.Errorf("读取流失败: %w", err)
	}
	return nil
}

// errMessage 从 OpenAI 风格错误响应 {"error":{"message":...}} 里取人话，取不到原样返回
func errMessage(b []byte) string {
	var e struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(b, &e) == nil && e.Error.Message != "" {
		return e.Error.Message
	}
	return string(b)
}

// PingProvider 测供应商连通性与 Key 有效性：发一条 max_tokens=1 的最省请求。
// HTTP 200 = 通过；401/403 = Key 问题；其余状态码带出响应原文（多为模型名/参数问题，
// 说明网络与认证已通），由调用方展示给用户判断。
func PingProvider(baseURL, apiKey, model string) error {
	body, err := json.Marshal(map[string]any{
		"model":      model,
		"messages":   []Message{{Role: "user", Content: "ping"}},
		"max_tokens": 1,
		"stream":     false,
	})
	if err != nil {
		return fmt.Errorf("构造请求失败: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("构造请求失败: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("连接失败: %w", err)
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
	switch {
	case resp.StatusCode == http.StatusOK:
		return nil
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return fmt.Errorf("API Key 无效或无权限（HTTP %d）：%s", resp.StatusCode, errMessage(msg))
	default:
		return fmt.Errorf("接口返回 HTTP %d：%s", resp.StatusCode, errMessage(msg))
	}
}
