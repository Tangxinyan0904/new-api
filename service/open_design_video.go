package service

import (
	"context"
	"errors"
	"image"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/abema/go-mp4"
	_ "golang.org/x/image/bmp"
)

// The plugin decodes the media roles and parameters. Only the gateway can
// read local file handles or perform a signed PUT to a storage host.
const OpenDesignVideoTasks = OpenDesignMediaOrigin + "/api/v1/media/videos/tasks"

var errDesignVideoFile = errors.New("invalid HappyWan media file or duration")
var errDesignVideoUpload = errors.New("OpenDesign could not upload the HappyWan media")

// Inspect all files before reserving quota. Never accept a client-declared
// length as a billing fact or let an invalid file cause a partial upload.
func OpenDesignVideoInputSeconds(ctx context.Context, files map[string][]*multipart.FileHeader) (float64, error) {
	var seconds float64
	for field, parts := range files {
		for _, file := range parts {
			if err := ctx.Err(); err != nil {
				return 0, err
			}
			duration, err := inspectDesignVideoFile(field, file)
			if err != nil {
				return 0, err
			}
			seconds += duration
			if seconds > relaycommon.MaxTaskDurationSeconds-45 {
				return 0, errDesignVideoFile
			}
		}
	}
	return seconds, nil
}

func inspectDesignVideoFile(field string, file *multipart.FileHeader) (float64, error) {
	f, err := file.Open()
	if err != nil {
		return 0, errDesignVideoFile
	}
	defer f.Close()
	declared := file.Header.Get("Content-Type")
	switch field {
	case "first_frame", "input_reference", "last_frame", "reference_image":
		if file.Size > 30<<20 {
			return 0, errDesignVideoFile
		}
		config, format, err := image.DecodeConfig(f)
		if err != nil || declared != "image/"+format || config.Width < 1 || config.Height < 1 {
			return 0, errDesignVideoFile
		}
		switch format {
		case "jpeg", "png", "webp", "bmp":
			return 0, nil
		}
	case "reference_video":
		if (declared != "video/mp4" && declared != "video/quicktime") || file.Size > 200<<20 {
			return 0, errDesignVideoFile
		}
		// Only the movie header and handler types are needed. Avoid expanding
		// every sample in a long video and reject audio-only MP4 containers.
		boxes, err := mp4.ExtractBoxesWithPayload(f, nil, []mp4.BoxPath{
			{mp4.BoxTypeMoov(), mp4.BoxTypeMvhd()},
			{mp4.BoxTypeMoov(), mp4.BoxTypeTrak(), mp4.BoxTypeMdia(), mp4.BoxTypeHdlr()},
		})
		if err != nil {
			return 0, errDesignVideoFile
		}
		var duration float64
		hasVideo := false
		for _, box := range boxes {
			switch header := box.Payload.(type) {
			case *mp4.Mvhd:
				if duration != 0 || header.Timescale == 0 || header.GetDuration() == 0 {
					return 0, errDesignVideoFile
				}
				duration = float64(header.GetDuration()) / float64(header.Timescale)
			case *mp4.Hdlr:
				hasVideo = hasVideo || string(header.HandlerType[:]) == "vide"
			}
		}
		if hasVideo && duration > 0 && duration <= relaycommon.MaxTaskDurationSeconds {
			return duration, nil
		}
	case "reference_audio":
		if file.Size > 15<<20 {
			return 0, errDesignVideoFile
		}
		var buf [512]byte
		n, err := io.ReadFull(f, buf[:])
		if n == 0 || (err != nil && !errors.Is(err, io.ErrUnexpectedEOF)) {
			return 0, errDesignVideoFile
		}
		actual := http.DetectContentType(buf[:n])
		mp3Frame := n >= 2 && buf[0] == 0xff && buf[1]&0xe0 == 0xe0
		if declared == "audio/wav" && actual == "audio/wave" || declared == "audio/mpeg" && (actual == "audio/mpeg" || mp3Frame) {
			return 0, nil
		}
	}
	return 0, errDesignVideoFile
}

// OpenDesignVideoBody uses the channel's client for API calls, and a separate
// public-only, non-redirecting client without credentials for signed uploads.
func OpenDesignVideoBody(ctx context.Context, api *http.Client, authorization string, body map[string]any, files map[string][]*multipart.FileHeader) ([]byte, error) {
	if api == nil || !strings.HasPrefix(authorization, "Bearer ") || len(authorization) <= len("Bearer ") {
		return nil, errDesignVideoUpload
	}
	storage, err := studioFileClient()
	if err != nil {
		return nil, errDesignVideoUpload
	}
	guarded := *api
	guarded.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	guarded.Jar = nil
	client := designMediaClient{api: &guarded, uploads: storage, authorization: authorization}
	return client.videoBody(ctx, body, files)
}

func (c designMediaClient) videoBody(ctx context.Context, body map[string]any, files map[string][]*multipart.FileHeader) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	payload := maps.Clone(body)
	// Map iteration would put frames and numbered references in arbitrary order.
	for _, group := range []struct{ field, key, role string }{
		{"first_frame", "images", "first_frame"},
		{"input_reference", "images", "first_frame"},
		{"last_frame", "images", "last_frame"},
		{"reference_image", "images", "reference"},
		{"reference_video", "videos", ""},
		{"reference_audio", "audios", ""},
	} {
		for _, file := range files[group.field] {
			src, err := file.Open()
			if err != nil {
				return nil, errDesignVideoUpload
			}
			id, err := c.uploadAsset(ctx, src, file.Header.Get("Content-Type"), file.Size)
			src.Close()
			if err != nil {
				return nil, errDesignVideoUpload
			}
			item := map[string]string{"asset_id": id}
			if group.role != "" {
				item["role"] = group.role
			}
			items, _ := payload[group.key].([]map[string]string)
			payload[group.key] = append(items, item)
		}
	}
	return common.Marshal(payload)
}
