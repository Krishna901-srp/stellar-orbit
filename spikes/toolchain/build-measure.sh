#!/usr/bin/env bash
# Builds the hello-world contract and records wall time + peak RSS of rustc/cargo/stellar processes.
set -u
export PATH=$HOME/.cargo/bin:$HOME/.local/bin:$PATH
export CARGO_BUILD_JOBS=2
cd "$(dirname "$0")/hello"
LOG=../build.log; : > $LOG
peak=0
( while true; do s=$(ps -C rustc,cargo,stellar,cc,ld -o rss= 2>/dev/null | awk '{t+=$1} END{print t+0}'); echo $s; sleep 1; done ) > ../rss.samples &
SP=$!
start=$(date +%s)
stellar contract build >> $LOG 2>&1; rc=$?
end=$(date +%s)
kill $SP
peak=$(sort -n ../rss.samples | tail -1)
echo "exit=$rc wall_seconds=$((end-start)) peak_rss_total_kb=$peak" | tee -a $LOG
