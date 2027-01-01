module example.com/depguard-fixture

go 1.27

require github.com/jackc/pgx/v5 v5.0.0

replace github.com/jackc/pgx/v5 => ./stub/pgx
