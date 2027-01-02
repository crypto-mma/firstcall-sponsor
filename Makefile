.PHONY: test test-engine test-bench test-web bench serve hygiene

test: test-engine test-bench test-web hygiene

# Runs the templates in the real Ootle engine.
test-engine:
	cargo test -p engine_tests -p request_card_companion

test-bench:
	node --test bench/test/*.test.mjs

test-web:
	node --test web-test/*.test.mjs

# Offline: replays evidence/esmeralda, then writes bench/results.json and web/data.json.
bench:
	node bench/bench.mjs
	node scripts/web-data.mjs

# The web app at http://127.0.0.1:8080
serve:
	python3 -m http.server 8080 --bind 127.0.0.1 --directory web

hygiene:
	node scripts/hygiene.mjs
