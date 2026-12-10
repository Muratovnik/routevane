package httpfeed

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/Muratovnik/routevane/internal/domain"
	"go.yaml.in/yaml/v3"
)

// DecodeRules accepts positive destinations only. A match for an exact name,
// an exception or an include cannot safely become a domain suffix.
func DecodeRules(body []byte) ([]domain.Resource, int, error) {
	if len(body) > MaxBytes {
		return nil, 0, ErrFeedTooLarge
	}
	if !utf8.Valid(body) || bytes.IndexByte(body, 0) >= 0 {
		return nil, 0, ErrMalformedFeed
	}
	data := strings.TrimSpace(strings.TrimPrefix(string(body), "\ufeff"))
	if strings.HasPrefix(data, "[") || strings.HasPrefix(data, "{") {
		if !json.Valid([]byte(data)) {
			return nil, 0, ErrMalformedFeed
		}
		return decodeJSON([]byte(data))
	}
	isPayload := false
	lines := strings.Split(data, "\n")
	for _, raw := range lines {
		first := strings.TrimSpace(raw)
		if first == "" || strings.HasPrefix(first, "#") {
			continue
		}
		if strings.HasPrefix(first, "<") {
			return nil, 0, ErrMalformedFeed
		}
		if strings.HasPrefix(first, "payload:") {
			isPayload = true
			var doc yaml.Node
			decoder := yaml.NewDecoder(strings.NewReader(data))
			if err := decoder.Decode(&doc); err != nil || len(doc.Content) != 1 {
				return nil, 0, ErrMalformedFeed
			}
			if decoder.Decode(&yaml.Node{}) != io.EOF {
				return nil, 0, ErrMalformedFeed
			}
			root := doc.Content[0]
			if root.Kind != yaml.MappingNode || len(root.Content) != 2 || root.Content[0].Value != "payload" || root.Content[1].Kind != yaml.SequenceNode {
				return nil, 0, ErrMalformedFeed
			}
			lines = make([]string, 0, len(root.Content[1].Content))
			for _, node := range root.Content[1].Content {
				if node.Kind != yaml.ScalarNode || node.Tag != "!!str" || node.Anchor != "" {
					return nil, 0, ErrMalformedFeed
				}
				lines = append(lines, node.Value)
			}
		}
		break
	}
	entries := make([]domain.Resource, 0, 64)
	skipped := 0
	for _, raw := range lines {
		line, _, _ := strings.Cut(raw, "#")
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "//") {
			continue
		}
		value, ok := ruleEntry(line)
		// In a Mihomo domain payload only +. includes both the name and
		// its descendants. A bare name must not turn into a suffix.
		if isPayload && value.Kind == domain.ResourceDomain && !strings.HasPrefix(line, "+.") && !strings.HasPrefix(line, "DOMAIN-SUFFIX,") {
			ok = false
		}
		if !ok {
			skipped++
			continue
		}
		if len(entries) >= MaxEntries {
			return nil, 0, ErrTooManyEntries
		}
		entries = append(entries, value)
	}
	return entries, skipped, nil
}

func ruleEntry(line string) (domain.Resource, bool) {
	bad := domain.Resource{}
	fields := strings.Fields(line)
	if len(fields) >= 5 && strings.EqualFold(fields[0], "route") && strings.EqualFold(fields[1], "add") && strings.EqualFold(fields[3], "mask") {
		addr, e := netip.ParseAddr(fields[2])
		mask, m := netip.ParseAddr(fields[4])
		if e != nil || m != nil || !addr.Is4() || !mask.Is4() {
			return bad, false
		}
		ones, bits := net.IPMask(mask.AsSlice()).Size()
		if bits != 32 {
			return bad, false
		}
		if ones == 32 {
			return parseEntry(addr.String())
		}
		return parseEntry(addr.String() + "/" + strconv.Itoa(ones))
	}
	if len(fields) == 0 {
		return bad, false
	}
	for _, attribute := range fields[1:] {
		if !strings.HasPrefix(attribute, "@") {
			return bad, false
		}
	}
	token := fields[0]
	parts := strings.Split(token, ",")
	if len(parts) > 1 {
		if len(parts) > 3 || (len(parts) == 3 && parts[2] != "no-resolve") {
			return bad, false
		}
		item, ok := parseEntry(parts[1])
		if !ok {
			return bad, false
		}
		switch parts[0] {
		case "DOMAIN-SUFFIX":
			return item, len(parts) == 2 && item.Kind == domain.ResourceDomain && strings.Contains(parts[1], ".")
		case "IP-CIDR", "IP-CIDR6":
			return item, item.Kind == domain.ResourcePrefix && (item.Prefix.Addr().Is6() == (parts[0] == "IP-CIDR6"))
		default:
			return bad, false
		}
	}
	token = strings.TrimPrefix(strings.TrimPrefix(token, "domain:"), "+.")
	item, ok := parseEntry(token)
	if !ok || (item.Kind == domain.ResourceDomain && !strings.Contains(token, ".")) {
		return bad, false
	}
	if token != fields[0] && item.Kind != domain.ResourceDomain {
		return bad, false
	}
	return item, true
}
