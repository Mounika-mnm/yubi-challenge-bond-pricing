.PHONY: run test ui docker-build docker-run clean

run:
	node src/cli.ts

test:
	node --test tests/*.test.ts

ui:
	node src/server.ts

docker-build:
	docker build -t yubi-bond-pricing .

docker-run: docker-build
	docker run --rm yubi-bond-pricing

clean:
	rm -rf out
