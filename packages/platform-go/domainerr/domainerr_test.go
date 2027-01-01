package domainerr_test

import (
	"errors"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/lieucongduy182/ticketing-microservices/packages/platform-go/domainerr"
)

func TestConstructors(t *testing.T) {
	details := map[string]any{"holdStatus": "EXPIRED"}
	cases := []struct {
		err  *domainerr.Error
		kind domainerr.Kind
		code string
	}{
		{domainerr.NotFound("no hold"), domainerr.KindNotFound, "NOT_FOUND"},
		{domainerr.Validation("bad", details), domainerr.KindValidation, "VALIDATION"},
		{domainerr.Conflict("taken", details), domainerr.KindConflict, "CONFLICT"},
		{domainerr.Unauthorized("who"), domainerr.KindUnauthorized, "UNAUTHORIZED"},
		{domainerr.Forbidden("no"), domainerr.KindForbidden, "FORBIDDEN"},
	}
	for _, c := range cases {
		require.Equal(t, c.kind, c.err.Kind)
		require.Equal(t, c.code, string(c.err.Kind))
		require.Equal(t, c.err.Message, c.err.Error())
	}
}

func TestErrorUnwrapsThroughWrapping(t *testing.T) {
	wrapped := fmt.Errorf("hold: %w", domainerr.Conflict("taken", map[string]any{"a": 1}))
	var de *domainerr.Error
	require.True(t, errors.As(wrapped, &de))
	require.Equal(t, domainerr.KindConflict, de.Kind)
	require.Equal(t, map[string]any{"a": 1}, de.Details)
}
