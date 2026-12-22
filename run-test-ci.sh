#!/usr/bin/env bash

pnpm run unit-tests
UT=$?
pnpm run e2e
E2E=$?
exit $((UT + E2E))
