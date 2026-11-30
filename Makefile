.PHONY: all test bench check clean

all: test bench

test:
	node --test

bench:
	node tools/bench.mjs

# Live Wowhead pages, so not part of `all` or CI.
check:
	node tools/check.mjs

clean:
	rm -rf out
