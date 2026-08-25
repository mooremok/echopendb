package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// sseServer 起一个 OpenAI 兼容的 mock 端点，逐条写 SSE data 行
func sseServer(t *testing.T, lines []string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer sk-test" {
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":{"message":"Authentication Fails, Your api key is invalid"}}`)
			return
		}
		var req struct {
			Model    string    `json:"model"`
			Messages []Message `json:"messages"`
			Stream   bool      `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Model != "deepseek-v4-flash" || !req.Stream {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":{"message":"bad request"}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fl := w.(http.Flusher)
		for _, l := range lines {
			fmt.Fprintln(w, l)
			fmt.Fprintln(w)
			fl.Flush()
		}
	}))
}

func TestStreamChat(t *testing.T) {
	srv := sseServer(t, []string{
		`data: {"choices":[{"delta":{"reasoning_content":"想"}}]}`,
		`data: {"choices":[{"delta":{"reasoning_content":"一想"}}]}`,
		`: keep-alive`,
		`data: {"choices":[{"delta":{"content":"你好"}}]}`,
		`data: {"choices":[{"delta":{"content":"，世界"}}]}`,
		`data: [DONE]`,
	})
	defer srv.Close()
	old := BaseURL
	BaseURL = srv.URL
	defer func() { BaseURL = old }()

	var reasoning, delta string
	err := StreamChat(context.Background(), "sk-test", "deepseek-v4-flash", true,
		[]Message{{Role: "user", Content: "hi"}},
		func(c Chunk) {
			reasoning += c.Reasoning
			delta += c.Delta
		})
	if err != nil {
		t.Fatal(err)
	}
	if reasoning != "想一想" || delta != "你好，世界" {
		t.Fatalf("reasoning=%q delta=%q", reasoning, delta)
	}
}

func TestStreamChatHTTPError(t *testing.T) {
	srv := sseServer(t, nil)
	defer srv.Close()
	old := BaseURL
	BaseURL = srv.URL
	defer func() { BaseURL = old }()

	err := StreamChat(context.Background(), "sk-wrong", "deepseek-v4-flash", true, nil, func(Chunk) {})
	if err == nil || !strings.Contains(err.Error(), "401") || !strings.Contains(err.Error(), "api key is invalid") {
		t.Fatalf("应带出状态码与接口报错原文，got %v", err)
	}
}

func TestStreamChatCancel(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fl := w.(http.Flusher)
		for i := 0; ; i++ {
			select {
			case <-r.Context().Done(): // 客户端断开即停；不看断开的无限写会让 Close() 在 Windows 上永久等待
				return
			case <-time.After(20 * time.Millisecond):
			}
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"%d\"}}]}\n\n", i)
			fl.Flush()
		}
	}))
	defer srv.Close()
	old := BaseURL
	BaseURL = srv.URL
	defer func() { BaseURL = old }()

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(100 * time.Millisecond)
		cancel()
	}()
	start := time.Now()
	err := StreamChat(ctx, "sk-test", "deepseek-v4-flash", true, nil, func(Chunk) {})
	if err != nil {
		t.Fatalf("ctx 取消应返回 nil，got %v", err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatal("取消后没有及时退出")
	}
}
