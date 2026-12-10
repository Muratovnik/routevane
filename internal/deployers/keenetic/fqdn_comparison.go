package keenetic

import (
	"context"
	"net/netip"
	"strings"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/domain"
	"go4.org/netipx"
)

type fqdnCoverage struct {
	domains   map[string]bool
	addresses *netipx.IPSet
}

type fqdnCoverageScope struct {
	iface         string
	requireReject bool
}

type entriesByScope map[fqdnCoverageScope][]string

func (byScope entriesByScope) add(iface string, reject bool, entries []string) {
	routed := fqdnCoverageScope{iface: iface}
	byScope[routed] = append(byScope[routed], entries...)
	if reject {
		protected := fqdnCoverageScope{iface: iface, requireReject: true}
		byScope[protected] = append(byScope[protected], entries...)
	}
}

func (byScope entriesByScope) coverage() map[fqdnCoverageScope]fqdnCoverage {
	result := make(map[fqdnCoverageScope]fqdnCoverage, len(byScope))
	for scope, entries := range byScope {
		result[scope] = coverageOf(entries)
	}
	return result
}

func entryPrefix(entry string) (netip.Prefix, bool) {
	if a, err := domain.ParseAddr(entry); err == nil {
		return netip.PrefixFrom(a, a.BitLen()), true
	}
	p, err := domain.ParsePrefix(entry)
	return p, err == nil
}

func coverageOf(entries []string) fqdnCoverage {
	c := fqdnCoverage{domains: map[string]bool{}}
	var builder netipx.IPSetBuilder
	for _, entry := range entries {
		if p, ok := entryPrefix(entry); ok {
			builder.AddPrefix(p)
		} else if name, err := domain.NormalizeDomain(entry); err == nil {
			c.domains[name] = true
		}
	}
	c.addresses, _ = builder.IPSet()
	return c
}

func (c fqdnCoverage) covers(entry string) bool {
	if p, ok := entryPrefix(entry); ok {
		return c.addresses != nil && c.addresses.ContainsPrefix(p)
	}
	name, err := domain.NormalizeDomain(entry)
	if err != nil {
		return false
	}
	for name != "" {
		if c.domains[name] {
			return true
		}
		_, rest, _ := strings.Cut(name, ".")
		name = rest
	}
	return false
}

func (d *FQDNDeployer) CompareFQDNGroups(ctx context.Context, device application.DeviceInfo, connection application.Connection, artifact application.DeployArtifact) ([]application.FQDNComparison, error) {
	wanted, err := artifactGroups(artifact)
	if err != nil {
		return nil, err
	}
	session, err := d.routes().connect(ctx, connection)
	if err != nil {
		return nil, err
	}
	defer session.close()
	existing, routes, err := session.observedGroups(ctx)
	if err != nil {
		return nil, err
	}
	owned := make(map[string]bool, len(artifact.OwnedFQDNGroups))
	observed := entriesByScope{}
	for _, record := range artifact.OwnedFQDNGroups {
		owned[record.Name] = true
		group := existing[record.Name]
		route := routes[record.Name]
		if group.Excluded || route.Ambiguous || route.Interface == "" || route.Gateway != "" {
			continue
		}
		observed.add(route.Interface, route.Reject, group.Entries)
	}
	active := observed.coverage()
	published := entriesByScope{}
	for _, group := range wanted {
		published.add(device.Interface, group.Reject, group.Entries)
	}
	after := published.coverage()
	result := make([]application.FQDNComparison, 0)
	for _, name := range sortedNames(existing) {
		if owned[name] {
			continue
		}
		g := existing[name]
		r := routes[name]
		item := application.FQDNComparison{Name: name, Description: g.Description, Interface: r.Interface, Gateway: r.Gateway, Auto: r.Auto, Reject: r.Reject, Excluded: g.Excluded, Ambiguous: r.Ambiguous, Entries: sortedEntries(g.Entries), UncoveredOnRouter: []string{}, UncoveredAfterSend: []string{}}
		if item.Entries == nil {
			item.Entries = []string{}
		}
		direct := r.Interface != "" && !r.Ambiguous && r.Gateway == ""
		// A non-exclusive parent domain or network routes its children through
		// the tunnel but cannot replace their protection when the tunnel drops.
		scope := fqdnCoverageScope{iface: r.Interface, requireReject: r.Reject}
		currentCoverage, publishedCoverage := active[scope], after[scope]
		for _, entry := range item.Entries {
			if direct && currentCoverage.covers(entry) {
				item.OnRouter++
			} else {
				item.UncoveredOnRouter = append(item.UncoveredOnRouter, entry)
			}
			if direct && publishedCoverage.covers(entry) {
				item.AfterSend++
			} else {
				item.UncoveredAfterSend = append(item.UncoveredAfterSend, entry)
			}
		}
		result = append(result, item)
	}
	return result, nil
}
