// Package domainerr is the Go side of the TS DomainError contract (packages/ddd/src/domain-error.ts).
package domainerr

import "errors"

// Kind values are spelled like the TS DomainErrorCode so both stacks share one vocabulary.
type Kind string

const (
	KindNotFound     Kind = "NOT_FOUND"
	KindValidation   Kind = "VALIDATION"
	KindConflict     Kind = "CONFLICT"
	KindUnauthorized Kind = "UNAUTHORIZED"
	KindForbidden    Kind = "FORBIDDEN"
)

// Error is a business-rule failure. Details are sent to clients, so keep them client-safe.
type Error struct {
	Kind    Kind
	Message string
	Details map[string]any
}

func (e *Error) Error() string { return e.Message }

var ErrUpstreamUnavailable = errors.New("upstream unavailable")

func NotFound(msg string) *Error { return &Error{Kind: KindNotFound, Message: msg} }

func Validation(msg string, details map[string]any) *Error {
	return &Error{Kind: KindValidation, Message: msg, Details: details}
}

func Conflict(msg string, details map[string]any) *Error {
	return &Error{Kind: KindConflict, Message: msg, Details: details}
}

func Unauthorized(msg string) *Error { return &Error{Kind: KindUnauthorized, Message: msg} }

func Forbidden(msg string) *Error { return &Error{Kind: KindForbidden, Message: msg} }
