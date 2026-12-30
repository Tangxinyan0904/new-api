package service

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"maps"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/tidwall/gjson"
)

// Only user messages and explicit input fields enter the model payload.
// System prompts, assistant history, tool output and arbitrary attachments
// remain available to the authorized human reviewer in the separate body.
type ReviewPart struct {
	Index int    `json:"index"`
	Kind  string `json:"kind"`
	Text  string `json:"text,omitempty"`
	Name  string `json:"name,omitempty"`
	URL   string `json:"url,omitempty"`
	MIME  string `json:"mime,omitempty"`
	Size  int    `json:"size,omitempty"`
	Data  []byte `json:"-"`
}

type ReviewContent struct {
	Parts           []ReviewPart        `json:"parts"`
	Fields          map[string][]string `json:"fields,omitempty"`
	unresolvedImage bool
}

var reviewFieldSeparator = strings.NewReplacer("-", "", "_", "")

func reviewCredential(name string) bool {
	switch reviewFieldSeparator.Replace(strings.ToLower(strings.TrimSuffix(name, "[]"))) {
	case "authorization", "proxyauthorization", "xapikey", "xgoogapikey", "apikey", "apisecret", "password",
		"clientsecret", "accesstoken", "refreshtoken", "idtoken", "token", "secretkey", "cookie", "sessiontoken",
		"privatekey", "authtoken", "mjapisecret", "ximagestudioapikey", "sessionid", "bearertoken":
		return true
	}
	return false
}

// Preserve numbers, whitespace and attachments outside credential values.
func redactReviewJSON(body []byte) []byte {
	var out bytes.Buffer
	pos := 0
	var visit func(gjson.Result, int)
	visit = func(value gjson.Result, depth int) {
		if !value.IsObject() && !value.IsArray() {
			return
		}
		value.ForEach(func(key, v gjson.Result) bool {
			if reviewCredential(key.Str) || depth >= 128 {
				out.Write(body[pos:v.Index])
				out.WriteString(`"[redacted]"`)
				pos = v.Index + len(v.Raw)
			} else if v.Type == gjson.JSON {
				visit(v, depth+1)
			}
			return true
		})
	}
	visit(gjson.ParseBytes(body), 0)
	if pos == 0 {
		return body
	}
	out.Write(body[pos:])
	return out.Bytes()
}

func sanitizeReviewBody(mediaType string, body []byte) ([]byte, error) {
	typ, params, _ := mime.ParseMediaType(mediaType)
	switch typ {
	case "multipart/form-data":
		// Scan headers first. Ordinary uploads keep their exact original
		// representation and need no second full-size buffer.
		reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
		for {
			part, err := reader.NextRawPart()
			if errors.Is(err, io.EOF) {
				return body, nil
			}
			if err != nil {
				return nil, err
			}
			if reviewCredential(part.FormName()) {
				break
			}
		}
		reader = multipart.NewReader(bytes.NewReader(body), params["boundary"])
		var output bytes.Buffer
		writer := multipart.NewWriter(&output)
		if err := writer.SetBoundary(params["boundary"]); err != nil {
			return nil, err
		}
		for {
			part, err := reader.NextRawPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return nil, err
			}
			dst, err := writer.CreatePart(part.Header)
			if err != nil {
				return nil, err
			}
			if reviewCredential(part.FormName()) {
				_, err = io.WriteString(dst, "[redacted]")
			} else {
				_, err = io.Copy(dst, part)
			}
			if err != nil {
				return nil, err
			}
		}
		if err := writer.Close(); err != nil {
			return nil, err
		}
		return output.Bytes(), nil
	case "application/x-www-form-urlencoded":
		values, err := url.ParseQuery(string(body))
		if err != nil {
			return nil, err
		}
		changed := false
		for k := range values {
			if reviewCredential(k) {
				values.Set(k, "[redacted]")
				changed = true
			}
		}
		if changed {
			return []byte(values.Encode()), nil
		}
	default:
		if common.Valid(body) {
			return redactReviewJSON(body), nil
		}
	}
	return body, nil
}

func (c *ReviewContent) addFile(name string, data []byte, image bool) {
	name = path.Base(strings.ReplaceAll(name, `\`, "/"))
	if name == "." || name == "/" || name == ".." {
		name = "attachment"
	}
	typ := http.DetectContentType(data)
	kind := "file"
	if image {
		switch typ {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
			kind = "image"
			if name == "image" || name == "attachment" {
				name += "." + strings.TrimPrefix(typ, "image/")
			}
		}
	}
	c.Parts = append(c.Parts, ReviewPart{Kind: kind, Name: name, MIME: typ, Size: len(data), Data: data})
}

func (c *ReviewContent) addInlineFile(name, encoded string, image bool) {
	if strings.HasPrefix(encoded, "data:") {
		meta, payload, ok := strings.Cut(encoded, ",")
		if !ok || !strings.HasSuffix(meta, ";base64") {
			c.unresolvedImage = c.unresolvedImage || image
			return
		}
		encoded = payload
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil && !strings.Contains(encoded, "=") {
		data, err = base64.RawStdEncoding.DecodeString(encoded)
	}
	if err != nil || len(data) == 0 {
		c.unresolvedImage = c.unresolvedImage || image
		return
	}
	c.addFile(name, data, image)
	if image && c.Parts[len(c.Parts)-1].Kind != "image" {
		c.unresolvedImage = true
	}
}

func (c *ReviewContent) addImage(s string) {
	s = strings.TrimSpace(s)
	if s == "" {
		return
	}
	if strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "http://") {
		u, err := url.Parse(s)
		if err == nil && u.Hostname() != "" && u.User == nil {
			c.Parts = append(c.Parts, ReviewPart{Kind: "image", URL: s})
		} else {
			c.unresolvedImage = true
		}
		return
	}
	c.addInlineFile("image", s, true)
}

func (c *ReviewContent) collect(value any, field string, depth int) {
	if depth > 48 {
		return
	}
	switch v := value.(type) {
	case []any:
		for _, element := range v {
			c.collect(element, field, depth+1)
		}
	case string:
		switch field {
		case "image", "images", "image_url", "image_urls", "input_image", "reference_image", "reference_images", "first_frame", "last_frame":
			c.addImage(v)
		default:
			if strings.TrimSpace(v) != "" {
				c.Parts = append(c.Parts, ReviewPart{Kind: "text", Text: v})
			}
		}
	case map[string]any:
		if role, _ := v["role"].(string); role != "" && role != "user" && role != "human" {
			return
		}
		if thought, _ := v["thought"].(bool); thought {
			return
		}
		typ, _ := v["type"].(string)
		switch typ {
		case "response.create":
			if response, ok := v["response"].(map[string]any); ok {
				c.collect(response["input"], "input", depth+1)
				return
			}
		case "tool_result", "tool_use", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output",
			"server_tool_use", "computer_call", "computer_call_output", "reasoning", "output_text", "thinking", "redacted_thinking":
			return
		case "input_file", "file", "document", "input_audio":
			// These blocks can be downloaded in the console, but are never
			// turned into text or image messages for the review provider.
			for _, key := range []string{"file", "source", "input_audio"} {
				if block, ok := v[key].(map[string]any); ok {
					v = block
					break
				}
			}
			name, _ := v["filename"].(string)
			data, _ := v["file_data"].(string)
			if data == "" {
				data, _ = v["data"].(string)
			}
			if data != "" {
				c.addInlineFile(name, data, false)
			}
			return
		}
		if field == "image_url" || field == "image" || field == "images" || field == "reference_images" || typ == "input_image" || typ == "image_url" {
			if fileID, _ := v["file_id"].(string); fileID != "" {
				c.unresolvedImage = true
			}
			if u, _ := v["url"].(string); u != "" {
				c.addImage(u)
				return
			}
		}
		for _, source := range []string{"inlineData", "inline_data", "source", "fileData", "file_data"} {
			src, ok := v[source].(map[string]any)
			if !ok {
				continue
			}
			mimeType, _ := src["mimeType"].(string)
			if mimeType == "" {
				mimeType, _ = src["mime_type"].(string)
			}
			if mimeType == "" {
				mimeType, _ = src["media_type"].(string)
			}
			if !strings.HasPrefix(mimeType, "image/") && typ != "image" {
				if source == "inlineData" || source == "inline_data" {
					if data, _ := src["data"].(string); data != "" {
						name, _ := src["displayName"].(string)
						c.addInlineFile(name, data, false)
					}
				}
				continue
			}
			for _, key := range []string{"data", "url", "fileUri", "file_uri"} {
				if data, _ := src[key].(string); data != "" {
					c.addImage(data)
					break
				}
			}
		}
		for _, key := range []string{"messages", "contents", "input", "prompt", "text", "query", "content", "parts", "image", "images", "image_url", "image_urls", "input_image", "reference_image", "reference_images", "first_frame", "last_frame"} {
			if item, ok := v[key]; ok {
				c.collect(item, key, depth+1)
			}
		}
	}
}

func ParseReviewContent(mediaType string, body []byte) (ReviewContent, error) {
	c := ReviewContent{Parts: []ReviewPart{}}
	typ, params, _ := mime.ParseMediaType(mediaType)
	switch typ {
	case "multipart/form-data":
		c.Fields = map[string][]string{}
		reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
		for {
			p, err := reader.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return c, err
			}
			data, err := io.ReadAll(p)
			if err != nil {
				return c, err
			}
			name := p.FormName()
			if reviewCredential(name) {
				continue
			}
			if p.FileName() != "" || !utf8.Valid(data) || strings.HasPrefix(p.Header.Get("Content-Type"), "image/") {
				filename := p.FileName()
				if filename == "" {
					filename = name
				}
				c.addFile(filename, data, true)
			} else {
				c.Fields[name] = append(c.Fields[name], string(data))
			}
		}
	case "application/x-www-form-urlencoded":
		values, err := url.ParseQuery(string(body))
		if err != nil {
			return c, err
		}
		c.Fields = values
	default:
		var data any
		if common.UnmarshalNoCopy(body, &data) == nil {
			c.collect(data, "", 0)
		} else if typ == "text/plain" && utf8.Valid(body) {
			c.collect(string(body), "text", 0)
		} else if len(body) > 0 {
			c.addFile("body", body, strings.HasPrefix(typ, "image/"))
		}
	}
	for _, name := range slices.Sorted(maps.Keys(c.Fields)) {
		values := c.Fields[name]
		key := strings.TrimSuffix(name, "[]")
		for _, value := range values {
			var part any = value
			if (key == "messages" || key == "contents" || key == "input") && common.Valid([]byte(value)) {
				_ = common.UnmarshalJsonStr(value, &part)
			}
			c.collect(map[string]any{key: part}, "", 0)
		}
	}
	for i := range c.Parts {
		c.Parts[i].Index = i
	}
	return c, nil
}
