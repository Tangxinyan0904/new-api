package service

import (
	"bytes"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/tidwall/gjson"
)

// Keep event framing for downloads. A Write can end mid-rune or contain
// several events, so parsing happens after the callback, never per Write.
func reviewEvents(body []byte, visit func(start, end int, payload []byte)) {
	start, end, offset := -1, 0, 0
	var data []byte
	for raw := range bytes.Lines(body) {
		line := bytes.TrimSuffix(bytes.TrimSuffix(raw, []byte("\n")), []byte("\r"))
		if offset == 0 {
			line = bytes.TrimPrefix(line, []byte("\xef\xbb\xbf"))
		}
		offset += len(raw)
		if len(line) == 0 && start >= 0 {
			visit(start, end, data)
			start = -1
			continue
		}
		part, ok := bytes.CutPrefix(line, []byte("data:"))
		if !ok {
			continue
		}
		part = bytes.TrimPrefix(part, []byte(" "))
		end = offset - len(raw) + len(bytes.TrimRight(raw, "\r\n"))
		if start < 0 {
			start = end - len(part)
			data = part[:len(part):len(part)]
		} else {
			data = append(data, '\n')
			data = append(data, part...)
		}
	}
	if start >= 0 {
		visit(start, end, data)
	}
}

func (r *ReviewResponse) sanitize(disconnected bool) {
	body := r.Body
	data := bytes.TrimSpace(body)
	if r.MediaType == "" || r.MediaType == "application/octet-stream" || r.MediaType == "text/plain" {
		switch {
		case bytes.HasPrefix(data, []byte("data:")), bytes.HasPrefix(data, []byte("event:")):
			r.MediaType = "text/event-stream"
		case common.Valid(body):
			r.MediaType = "application/json"
		case r.MediaType == "":
			r.MediaType = "application/octet-stream"
		}
	}
	if r.MediaType == "text/event-stream" {
		var out bytes.Buffer
		pos := 0
		reviewEvents(body, func(start, end int, payload []byte) {
			trimmed := bytes.TrimSpace(payload)
			if bytes.Equal(trimmed, []byte("[DONE]")) {
				disconnected = false
				return
			}
			if len(trimmed) == 0 || (trimmed[0] != '{' && trimmed[0] != '[') {
				return
			}
			if !common.Valid(payload) {
				// A client disconnect can leave an incomplete JSON credential.
				r.Partial = true
				out.Write(body[pos:start])
				out.WriteString("[incomplete]")
				pos = end
				return
			}
			if disconnected {
				switch gjson.GetBytes(payload, "type").Str {
				case "response.completed", "message_stop":
					disconnected = false
				default:
					disconnected = !gjson.GetBytes(payload, "candidates.0.finishReason").Exists() && gjson.GetBytes(payload, "choices.0.finish_reason").Str == ""
				}
			}
			clean := redactReviewJSON(payload)
			if !bytes.Equal(clean, payload) {
				out.Write(body[pos:start])
				out.Write(bytes.ReplaceAll(clean, []byte("\n"), []byte("\ndata: ")))
				pos = end
			}
		})
		if pos > 0 {
			out.Write(body[pos:])
			r.Body = out.Bytes()
		}
	} else if r.MediaType == "application/json" || strings.HasSuffix(r.MediaType, "+json") {
		if common.Valid(body) {
			disconnected = false
			r.Body = redactReviewJSON(body)
		} else if len(body) > 0 {
			r.Partial = true
			r.Body = nil
		}
	}
	r.Partial = r.Partial || disconnected
	if len(r.Body) > maxReviewReply {
		r.Body = r.Body[:maxReviewReply]
		r.Partial = true
	}
}

type ReviewResponseView struct {
	Status    int    `json:"status"`
	MediaType string `json:"media_type"`
	Size      int    `json:"size"`
	Partial   bool   `json:"partial"`
	Text      string `json:"text"`
	Reasoning string `json:"reasoning"`
	Summary   string `json:"summary"`
	Encrypted bool   `json:"encrypted"`
	Preview   string `json:"preview"`
	HasMore   bool   `json:"has_more"`
}

// Bound extracted prose as well as raw JSON. All captured bytes remain
// available in the download, even for very long streams and large text fields.
type reviewText struct {
	strings.Builder
	truncated bool
}

func (t *reviewText) add(s string) {
	if t.truncated {
		return
	}
	if n := (128 << 10) - t.Len(); len(s) > n {
		for n > 0 && !utf8.RuneStart(s[n]) {
			n--
		}
		s = s[:n]
		t.truncated = true
	}
	t.WriteString(s)
}

// The public model response can have a reasoning summary, explicit reasoning,
// both, or only opaque encrypted state. Never interpret an encrypted blob,
// signature, tool argument or echoed input as model-authored prose.
type reviewOutput struct {
	text, reasoning, summary reviewText
	encrypted                bool
}

func (o *reviewOutput) part(v gjson.Result) {
	if v.Type == gjson.String {
		o.text.add(v.Str)
		return
	}
	switch v.Get("type").Str {
	case "reasoning":
		o.encrypted = o.encrypted || v.Get("encrypted_content").Str != ""
		o.reasoning.add(v.Get("text").Str)
		v.Get("summary").ForEach(func(_, p gjson.Result) bool {
			if p.Type == gjson.String {
				o.summary.add(p.Str)
			} else {
				o.summary.add(p.Get("text").Str)
			}
			return true
		})
		v.Get("content").ForEach(func(_, p gjson.Result) bool {
			o.reasoning.add(p.Get("text").Str)
			return true
		})
	case "redacted_thinking":
		o.encrypted = true
	case "thinking", "thinking_delta":
		o.reasoning.add(v.Get("thinking").Str)
	case "reasoning_text":
		o.reasoning.add(v.Get("text").Str)
	case "summary_text":
		o.summary.add(v.Get("text").Str)
	case "refusal":
		o.text.add(v.Get("refusal").Str)
	case "output_text", "text", "text_delta", "":
		if v.Get("thought").Bool() {
			o.reasoning.add(v.Get("text").Str)
		} else {
			o.text.add(v.Get("text").Str)
		}
	}
}

func (o *reviewOutput) message(v gjson.Result) {
	if role := v.Get("role").Str; role != "" && role != "assistant" && role != "model" {
		return
	}
	if reasoning := v.Get("reasoning_content"); reasoning.Type == gjson.String {
		o.reasoning.add(reasoning.Str)
	} else if thought := v.Get("reasoning"); thought.Type == gjson.String {
		o.reasoning.add(thought.Str)
	}
	content := v.Get("content")
	if content.Type == gjson.String {
		o.text.add(content.Str)
	} else if content.IsArray() {
		content.ForEach(func(_, part gjson.Result) bool { o.part(part); return true })
	}
	if refusal := v.Get("refusal"); refusal.Type == gjson.String {
		o.text.add(refusal.Str)
	}
}

func (o *reviewOutput) item(item gjson.Result) {
	if item.Get("type").Str == "message" {
		o.message(item)
	} else {
		o.part(item)
	}
}

func (o *reviewOutput) collect(value gjson.Result) {
	if value.IsArray() {
		value.ForEach(func(_, v gjson.Result) bool {
			if v.IsObject() {
				o.collect(v)
			}
			return true
		})
		return
	}
	switch {
	case value.Get("output").IsArray():
		value.Get("output").ForEach(func(_, item gjson.Result) bool { o.item(item); return true })
	case value.Get("choices").IsArray():
		value.Get("choices").ForEach(func(_, choice gjson.Result) bool {
			if delta := choice.Get("delta"); delta.IsObject() {
				o.message(delta)
			} else if message := choice.Get("message"); message.IsObject() {
				o.message(message)
			} else {
				o.text.add(choice.Get("text").Str)
			}
			return true
		})
	case value.Get("candidates").IsArray():
		value.Get("candidates").ForEach(func(_, candidate gjson.Result) bool {
			candidate.Get("content.parts").ForEach(func(_, v gjson.Result) bool { o.part(v); return true })
			return true
		})
	case value.Get("content").Exists():
		o.message(value)
	case value.Get("output_text").Type == gjson.String:
		o.text.add(value.Get("output_text").Str)
	case value.Get("error.message").Type == gjson.String:
		o.text.add(value.Get("error.message").Str)
	}
}

// Parse lazily, when a root administrator opens the response. Responses API
// streams often send the same text as deltas, done events and final output.
// Prefer the most complete representation for each channel, never all three.
func (r *ReviewResponse) Preview() ReviewResponseView {
	v := ReviewResponseView{Status: r.Status, MediaType: r.MediaType, Partial: r.Partial, Size: len(r.Body)}
	var delta, done, items, final reviewOutput
	switch {
	case r.MediaType == "text/event-stream":
		reviewEvents(r.Body, func(_, _ int, data []byte) {
			if !common.Valid(data) {
				return
			}
			event := gjson.ParseBytes(data)
			switch event.Get("type").Str {
			case "response.output_text.delta", "response.refusal.delta":
				delta.text.add(event.Get("delta").Str)
			case "response.reasoning_summary_text.delta":
				delta.summary.add(event.Get("delta").Str)
			case "response.reasoning_text.delta":
				delta.reasoning.add(event.Get("delta").Str)
			case "response.output_text.done":
				done.text.add(event.Get("text").Str)
			case "response.reasoning_summary_text.done":
				done.summary.add(event.Get("text").Str)
			case "response.reasoning_text.done":
				done.reasoning.add(event.Get("text").Str)
			case "response.output_item.done":
				items.item(event.Get("item"))
			case "response.completed", "response.incomplete", "response.failed", "response.cancelled":
				if event.Get("type").Str != "response.completed" {
					v.Partial = true
				}
				final.collect(event.Get("response"))
			case "content_block_start":
				delta.part(event.Get("content_block"))
			case "content_block_delta":
				delta.part(event.Get("delta"))
			default:
				delta.collect(event)
			}
		})
	case r.MediaType == "application/json" || strings.HasSuffix(r.MediaType, "+json"):
		data := gjson.ParseBytes(r.Body)
		if data.Get("status").Str == "incomplete" {
			v.Partial = true
		}
		final.collect(data)
	case r.MediaType == "text/plain" && utf8.Valid(r.Body):
		final.text.add(string(r.Body))
	}
	outputs := []*reviewOutput{&final, &items, &done, &delta}
	if v.Partial {
		// In a cut stream there may be more text than the last closed
		// output item. Prefer the longest available version per channel.
		outputs = []*reviewOutput{&delta, &final, &items, &done}
	}
	for _, output := range outputs {
		if v.Text == "" || (v.Partial && output.text.Len() > len(v.Text)) {
			v.Text = output.text.String()
		}
		if v.Reasoning == "" || (v.Partial && output.reasoning.Len() > len(v.Reasoning)) {
			v.Reasoning = output.reasoning.String()
		}
		if v.Summary == "" || (v.Partial && output.summary.Len() > len(v.Summary)) {
			v.Summary = output.summary.String()
		}
		v.Encrypted = v.Encrypted || output.encrypted
		v.HasMore = v.HasMore || output.text.truncated || output.reasoning.truncated || output.summary.truncated
	}
	if strings.HasPrefix(r.MediaType, "text/") || strings.HasSuffix(r.MediaType, "json") {
		n := min(len(r.Body), 128<<10)
		for n > 0 && n < len(r.Body) && !utf8.RuneStart(r.Body[n]) {
			n--
		}
		if utf8.Valid(r.Body[:n]) {
			v.Preview = string(r.Body[:n])
			v.HasMore = v.HasMore || n < len(r.Body)
		}
	}
	return v
}
