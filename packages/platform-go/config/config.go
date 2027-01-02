// Package config loads a service's typed settings from the environment.
package config

import "github.com/caarlos0/env/v11"

// Load parses T from the environment using its `env` / `envDefault` struct tags.
func Load[T any]() (T, error) {
	return env.ParseAs[T]()
}
