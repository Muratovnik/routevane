package httpfeed

import (
	"slices"
	"testing"
)

func TestRuleImportDoesNotWidenUnsupportedSelectors(t *testing.T) {
	for _, tc := range []struct {
		body    string
		want    []string
		skipped int
	}{
		{"\ufeff# comment\nA.Example @us\ndomain:b.example\ninclude:other\nfull:exact.example\nkeyword:example\nregexp:x\n10.1.2.999\nroute ADD 34.0.240.0 MASK 255.255.240.0 0.0.0.0\nroute ADD 8.8.8.8 MASK 255.0.255.0", []string{"a.example", "b.example", "34.0.240.0/20"}, 6},
		{"payload:\n  - a.example\n  - +.b.example\n  - DOMAIN-SUFFIX,c.example\n  - 8.8.8.8", []string{"b.example", "c.example", "8.8.8.8"}, 1},
		{"payload:\n  - '+.a.example'\n  - DOMAIN-SUFFIX,b.example\n  - IP-CIDR,8.8.8.0/24,no-resolve\n  - DOMAIN,exact.example\n  - DOMAIN-SUFFIX,c.example,DIRECT\n  - SRC-IP-CIDR,10.0.0.0/8", []string{"a.example", "b.example", "8.8.8.0/24"}, 3},
	} {
		rows, skipped, err := DecodeRules([]byte(tc.body))
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, row := range rows {
			got = append(got, row.CanonicalValue())
		}
		if !slices.Equal(got, tc.want) || skipped != tc.skipped {
			t.Fatalf("got %v, skipped %d", got, skipped)
		}
	}
}
func TestRuleImportRefusesPartialDocuments(t *testing.T) {
	for _, content := range []string{"payload: [allowed.example]\n---\npayload: [other.example]", "<html>\nwrong.example\n</html>"} {
		if _, _, err := DecodeRules([]byte(content)); err == nil {
			t.Fatal("accepted partial document")
		}
	}
}

func FuzzRuleImport(f *testing.F) {
	f.Add([]byte("payload:\n - +.a.example\n - 2.3.4.5\n"))
	f.Add([]byte("domain:b.example\ninclude:x"))
	f.Fuzz(func(t *testing.T, data []byte) {
		rows, _, err := DecodeRules(data)
		if err != nil {
			return
		}
		if len(rows) > MaxEntries {
			t.Fatal("unbounded import")
		}
		for _, row := range rows {
			if !row.IsValid() {
				t.Fatal("invalid destination")
			}
		}
	})
}
