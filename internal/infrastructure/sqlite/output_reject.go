package sqlite

import (
	"context"
	"database/sql"
	"errors"

	"github.com/Muratovnik/routevane/internal/application"
)

// The update merges one selection in SQL so simultaneous edits to different
// lists cannot overwrite each other.
func (s *Store) UpdateOutputFQDNReject(ctx context.Context, id, list string, reject bool) error {
	if err := s.preparePublication(); err != nil {
		return err
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var profile string
	err = tx.QueryRowContext(ctx, "SELECT profile_id FROM outputs WHERE id=? AND removed_at_ns=0", id).Scan(&profile)
	if errors.Is(err, sql.ErrNoRows) {
		return application.ErrNotFound
	}
	if err != nil {
		return err
	}
	if err := requireWritableProfile(ctx, tx, profile); err != nil {
		return err
	}
	if err := writeOutputReject(ctx, tx, id, list, reject); err != nil {
		return err
	}
	return tx.Commit()
}

func writeOutputReject(ctx context.Context, tx *sql.Tx, id, list string, reject bool) error {
	_, err := tx.ExecContext(ctx, `UPDATE outputs SET fqdn_reject_lists=(
	 SELECT json_group_array(value) FROM (
	   SELECT value FROM json_each(outputs.fqdn_reject_lists) WHERE value<>?
	   UNION SELECT ? WHERE ? ORDER BY 1
	 )
	) WHERE id=?`, list, list, reject, id)
	return err
}

func (s *Store) ImportFQDNGroup(ctx context.Context, outputID, profileID string, list application.CustomList, priority []string, reject bool) error {
	if !validCustomList(list) || list.CreatedAt.IsZero() || len(list.Domains) == 0 {
		return application.ErrFQDNImportInvalid
	}
	if err := s.preparePublication(); err != nil {
		return err
	}
	ctx, cancel := bounded(ctx)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var eligible int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM outputs WHERE id=? AND profile_id=? AND removed_at_ns=0 AND renderer_id='keenetic-fqdn-group'`, outputID, profileID).Scan(&eligible); err != nil {
		return err
	}
	if eligible != 1 {
		return application.ErrNotFound
	}
	if err := requireWritableProfile(ctx, tx, profileID); err != nil {
		return err
	}
	if err := insertCustomList(ctx, tx, list); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM profile_list_priorities WHERE profile_id=?", profileID); err != nil {
		return err
	}
	if err := writeComposition(ctx, tx, profileID, []string{list.ID}, nil, nil, priority); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE profiles SET updated_at_ns=? WHERE id=?", list.UpdatedAt.UnixNano(), profileID); err != nil {
		return err
	}
	if reject {
		if err := writeOutputReject(ctx, tx, outputID, list.ID, true); err != nil {
			return err
		}
	}
	return tx.Commit()
}
