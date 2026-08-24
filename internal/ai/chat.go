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
)

// BaseURL DeepSeek OpenAI 兼容端点；测试里会被改写到本地 mock
var BaseURL = "https://api.deepseek.com"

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
// ctx 取消时立即停止并返回 nil（视作正常打断）。
func StreamChat(ctx context.Context, apiKey, model string, thinking bool, msgs []Message, onChunk func(Chunk)) error {
	reqBody := map[string]any{
		"model":    model,
		"messages": msgs,
		"stream":   true,
		"thinking": map[string]string{"type": map[bool]string{true: "enabled", false: "disabled"}[thinking]},
	}
	b, err := json.Marshal(reqBody)
	if err != nil {
		return fmt.Errorf("构造请求失败: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, BaseURL+"/chat/completions", bytes.NewReader(b))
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
