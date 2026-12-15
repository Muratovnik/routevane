package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/Muratovnik/routevane/internal/application"
)

const devicePageSize = 200

const deviceColumns = `SELECT id,target_id,name,address,account,interface,auto_deliver,credential_stored,created_at_ns,updated_at_ns,credential_kind`

func validDevice(device application.Device) bool {
	return validID(device.ID) &&
		device.TargetID != "" && len(device.TargetID) <= 64 &&
		device.Name != "" && len([]rune(device.Name)) <= 120 &&
		device.Address != "" && len(device.Address) <= 512 &&
		len([]rune(device.Account)) <= 120 &&
		len([]rune(device.Interface)) <= 120 &&
		!device.CreatedAt.IsZero() && !device.UpdatedAt.IsZero()
}

func (s *Store) CreateDevice(ctx context.Context, device application.Device) error {
	if !validDevice(device) {
		return fmt.Errorf("invalid device")
	}
	if err := s.preparePublication(); err != nil {
		return err
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	var taken int
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM devices WHERE id=?`, device.ID).Scan(&taken); err != nil {
		return fmt.Errorf("check device identity: %w", err)
	}
	if taken != 0 {
		return application.ErrIdentityCollision
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO devices(id,target_id,name,address,account,interface,auto_deliver,credential_stored,created_at_ns,updated_at_ns,credential_kind) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
		device.ID, device.TargetID, device.Name, device.Address, device.Account, device.Interface, boolInt(device.AutoDeliver), boolInt(device.CredentialStored),
		device.CreatedAt.UTC().UnixNano(), device.UpdatedAt.UTC().UnixNano(), device.CredentialKind)
	if err != nil {
		return fmt.Errorf("insert device: %w", err)
	}
	return nil
}

func (s *Store) Device(ctx context.Context, id string) (application.Device, error) {
	if !validID(id) {
		return application.Device{}, application.ErrNotFound
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	return scanDevice(s.db.QueryRowContext(ctx, deviceColumns+` FROM devices WHERE id=?`, id))
}

func (s *Store) Devices(ctx context.Context) ([]application.Device, error) {
	ctx, cancel := bounded(ctx)
	defer cancel()
	return scanDevices(ctx, s.db, deviceColumns+` FROM devices ORDER BY created_at_ns ASC, id ASC`)
}

// DevicePage keeps the original oldest-first order. The ID breaks ties for
// registrations sharing a timestamp, such as rows restored in one transfer.
// A forgotten cursor no longer names a position. Refuse it so the reader can
// restart without mistaking a repeated first page for a complete registry.
func (s *Store) DevicePage(ctx context.Context, afterID string) (application.DevicePage, error) {
	if afterID != "" && !validID(afterID) {
		return application.DevicePage{}, application.ErrNotFound
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return application.DevicePage{}, fmt.Errorf("begin device page: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	query := deviceColumns + ` FROM devices`
	var args []any
	if afterID != "" {
		var created int64
		err := tx.QueryRowContext(ctx, `SELECT created_at_ns FROM devices WHERE id=?`, afterID).Scan(&created)
		if errors.Is(err, sql.ErrNoRows) {
			return application.DevicePage{}, application.ErrNotFound
		}
		if err != nil {
			return application.DevicePage{}, fmt.Errorf("read device cursor: %w", err)
		}
		query += ` WHERE (created_at_ns,id) > (?,?)`
		args = append(args, created, afterID)
	}
	query += ` ORDER BY created_at_ns ASC, id ASC LIMIT ?`
	rows, err := scanDevices(ctx, tx, query, append(args, devicePageSize+1)...)
	if err != nil {
		return application.DevicePage{}, err
	}
	page := application.DevicePage{Devices: rows}
	if len(rows) > devicePageSize {
		page.Devices = rows[:devicePageSize]
		page.NextCursor = rows[devicePageSize-1].ID
	}
	ids := make([]string, len(page.Devices))
	for i, device := range page.Devices {
		ids[i] = device.ID
	}
	page.Uses, err = readDeviceUses(ctx, tx, ids)
	if err != nil {
		return application.DevicePage{}, err
	}
	if err := tx.Commit(); err != nil {
		return application.DevicePage{}, fmt.Errorf("commit device page: %w", err)
	}
	return page, nil
}

func scanDevices(ctx context.Context, queryer profileQueryer, query string, args ...any) ([]application.Device, error) {
	rows, err := queryer.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list devices: %w", err)
	}
	defer func() { _ = rows.Close() }()
	devices := make([]application.Device, 0)
	for rows.Next() {
		device, err := scanDevice(rows)
		if err != nil {
			return nil, err
		}
		devices = append(devices, device)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list devices: %w", err)
	}
	return devices, nil
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

// UpdateDevice replaces the editable parts, the delivery flag and the saved-
// credential fact. The target is
// not editable: a device that became a different kind of device is a different
// device.
func (s *Store) UpdateDevice(ctx context.Context, device application.Device) error {
	if !validDevice(device) {
		return fmt.Errorf("invalid device")
	}
	if err := s.preparePublication(); err != nil {
		return err
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	result, err := s.db.ExecContext(ctx,
		`UPDATE devices SET name=?,address=?,account=?,interface=?,auto_deliver=?,credential_stored=?,updated_at_ns=?,credential_kind=? WHERE id=? AND target_id=?`,
		device.Name, device.Address, device.Account, device.Interface, boolInt(device.AutoDeliver), boolInt(device.CredentialStored), device.UpdatedAt.UTC().UnixNano(), device.CredentialKind, device.ID, device.TargetID)
	if err != nil {
		return fmt.Errorf("update device: %w", err)
	}
	if affected, err := result.RowsAffected(); err != nil || affected != 1 {
		return application.ErrNotFound
	}
	return nil
}

// DeleteDevice removes the entry. A device promises nothing to anyone -- unlike
// a published artifact, no subscription resolves to it -- so the append-only
// rule that protects publication does not apply here.
func (s *Store) DeleteDevice(ctx context.Context, id string) error {
	if !validID(id) {
		return application.ErrNotFound
	}
	if err := s.preparePublication(); err != nil {
		return err
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	result, err := s.db.ExecContext(ctx, `DELETE FROM devices WHERE id=?`, id)
	if err != nil {
		return fmt.Errorf("delete device: %w", err)
	}
	if affected, err := result.RowsAffected(); err != nil || affected != 1 {
		return application.ErrNotFound
	}
	return nil
}

func scanDevice(row rowScanner) (application.Device, error) {
	var device application.Device
	var autoDeliver, credentialStored int
	var created, updated int64
	if err := row.Scan(&device.ID, &device.TargetID, &device.Name, &device.Address, &device.Account, &device.Interface, &autoDeliver, &credentialStored, &created, &updated, &device.CredentialKind); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return application.Device{}, application.ErrNotFound
		}
		return application.Device{}, fmt.Errorf("read device: %w", err)
	}
	device.AutoDeliver = autoDeliver == 1
	device.CredentialStored = credentialStored == 1
	device.CreatedAt = unixNanos(created)
	device.UpdatedAt = unixNanos(updated)
	return device, nil
}
