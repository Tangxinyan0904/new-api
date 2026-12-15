package service

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"io"
	"mime/multipart"
	"net/textproto"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin/binding"
)

const (
	OpenDesignBanana   = "nano-banana-3"
	OpenDesignSeedream = "seedream-5.5"
	// Leave space for the multipart envelope and the prompt.
	StudioEditBytes = 33 << 20
)

var (
	errInvalidStudioEdit = errors.New("invalid image edit")
	banana3Name          = regexp.MustCompile(`(?i)^(?:nano[-_ ]?)?banana[-_ ]?3$`)
	seedream55Name       = regexp.MustCompile(`(?i)^seedream[-_ ]?5[.-]5$`)
)

// Match the complete last model segment. Earlier Banana names are native Gemini.
func OpenDesignModel(model string) string {
	name := model[strings.LastIndexByte(model, '/')+1:]
	switch {
	case seedream55Name.MatchString(name):
		return OpenDesignSeedream
	case banana3Name.MatchString(name):
		return OpenDesignBanana
	}
	return ""
}

// Only these scalar fields may cross the console boundary. The original
// filenames, external URLs, client-provided asset IDs and overrides never do.
type OpenDesignImage struct {
	Model          string  `json:"model" validate:"required"`
	Prompt         string  `json:"prompt" validate:"required"`
	N              *int    `json:"n,omitempty" validate:"omitempty,eq=1"`
	Size           *string `json:"size,omitempty" validate:"omitempty,oneof=1K 1.5K 2K 4K 8K"`
	AspectRatio    *string `json:"aspect_ratio,omitempty" validate:"omitempty,oneof=1:1 2:3 3:2 3:4 4:3 4:5 5:4 9:16 16:9 21:9 1:4 4:1 1:8 8:1"`
	Background     *string `json:"background,omitempty" validate:"omitempty,oneof=auto opaque transparent"`
	OutputFormat   *string `json:"output_format,omitempty" validate:"omitempty,oneof=png jpeg"`
	Seed           *int64  `json:"seed,omitempty" validate:"omitempty,min=-1,max=2147483647"`
	OptimizePrompt *bool   `json:"optimize_prompt,omitempty"`
	Watermark      *bool   `json:"watermark,omitempty"`
	ThinkingLevel  *string `json:"thinking_level,omitempty" validate:"omitempty,oneof=minimal medium high"`
	WebSearch      *bool   `json:"web_search,omitempty"`
	ImageSearch    *bool   `json:"image_search,omitempty"`
	Task           *string `json:"task,omitempty" validate:"omitempty,eq=upscale"`
}

func (p *OpenDesignImage) Validate(references int) error {
	if err := common.Validate.Struct(p); err != nil || strings.TrimSpace(p.Prompt) == "" || len(p.Prompt) > 1<<20 {
		return errInvalidStudioEdit
	}
	if p.Background != nil && *p.Background == "transparent" && p.OutputFormat != nil && *p.OutputFormat == "jpeg" {
		return errInvalidStudioEdit
	}
	if p.Size == nil {
		p.Size = common.GetPointer("1K")
	}
	switch OpenDesignModel(p.Model) {
	case OpenDesignBanana:
		if *p.Size == "1.5K" || references > 14 || (p.Task != nil && references != 1) || p.Seed != nil || p.OptimizePrompt != nil || p.Watermark != nil {
			return errInvalidStudioEdit
		}
	case OpenDesignSeedream:
		if *p.Size == "4K" || *p.Size == "8K" || references > 10 || p.ThinkingLevel != nil || p.WebSearch != nil || p.ImageSearch != nil || p.Task != nil {
			return errInvalidStudioEdit
		}
		if p.AspectRatio != nil {
			switch *p.AspectRatio {
			case "1:4", "4:1", "1:8", "8:1", "4:5", "5:4":
				return errInvalidStudioEdit
			}
		}
	default:
		return errInvalidStudioEdit
	}
	return nil
}

type StudioImageEdit struct {
	Model, Group, BaseURL, ContentType string
	Body                               []byte
}

// ParseStudioImageEdit rebuilds a canonical multipart body before the ordinary
// image relay or supplied-key transport sees it. It never passes routing fields.
func ParseStudioImageEdit(reader *multipart.Reader) (*StudioImageEdit, error) {
	form, err := reader.ReadForm(4 << 20)
	if err != nil {
		return nil, err
	}
	defer form.RemoveAll()
	files := form.File["image[]"]
	if len(files) == 0 || len(form.File) != 1 {
		return nil, errInvalidStudioEdit
	}
	for _, values := range form.Value {
		if len(values) != 1 {
			return nil, errInvalidStudioEdit
		}
	}
	var p OpenDesignImage
	if binding.MapFormWithTag(&p, form.Value, "json") != nil || p.Validate(len(files)) != nil {
		return nil, errInvalidStudioEdit
	}
	result := &StudioImageEdit{Model: p.Model}
	if base := form.Value["base_url"]; len(base) == 1 {
		result.BaseURL = base[0]
	}
	if group := form.Value["group"]; len(group) == 1 {
		result.Group = group[0]
	}
	raw, err := common.Marshal(p)
	if err != nil {
		return nil, err
	}
	var values map[string]common.RawMessage
	if err := common.Unmarshal(raw, &values); err != nil {
		return nil, err
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for name, val := range values {
		if err := writer.WriteField(name, common.JsonRawMessageToString(val)); err != nil {
			return nil, err
		}
	}
	var total int64
	for i, file := range files {
		total += file.Size
		if total > 32<<20 {
			return nil, errInvalidStudioEdit
		}
		src, format, err := openStudioReference(file)
		if err != nil {
			return nil, err
		}
		defer src.Close()
		header := make(textproto.MIMEHeader)
		header.Set("Content-Type", "image/"+format)
		header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="image[]"; filename="reference-%d.%s"`, i+1, format))
		dst, err := writer.CreatePart(header)
		if err != nil {
			return nil, err
		}
		if _, err = io.Copy(dst, src); err != nil {
			return nil, err
		}
	}
	if err = writer.Close(); err != nil {
		return nil, err
	}
	result.Body = body.Bytes()
	result.ContentType = writer.FormDataContentType()
	return result, nil
}

func openStudioReference(file *multipart.FileHeader) (multipart.File, string, error) {
	if file.Size <= 0 || file.Size > 15<<20 {
		return nil, "", errInvalidStudioEdit
	}
	src, err := file.Open()
	if err != nil {
		return nil, "", err
	}
	cfg, format, err := image.DecodeConfig(src)
	ext := strings.ToLower(filepath.Ext(file.Filename))
	if ext == ".jpg" {
		ext = ".jpeg"
	}
	if err != nil || (format != "png" && format != "jpeg" && format != "webp") || ext != "."+format ||
		cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 100_000_000 {
		src.Close()
		return nil, "", errInvalidStudioEdit
	}
	if _, err = src.Seek(0, io.SeekStart); err != nil {
		src.Close()
		return nil, "", err
	}
	return src, format, nil
}
