.PHONY: test test-engine test-bench bench hygiene

test: test-engine test-bench hygiene

# Runs both templates in the real Ootle engine.
test-engine:
	cargo test -p engine_tests

test-bench:
	node --test bench/test/*.test.mjs

# Offline: replays evidence/esmeralda and writes bench/results.json.
bench:
	node bench/bench.mjs

hygiene:
	node scripts/hygiene.mjs
