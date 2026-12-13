#!/bin/zsh
# 学習の見張り役。学習コマンドを動かし、<run>/log.jsonl が <分> 分以上更新されなければ止めて再開させる
# (学習は同じ --run で再実行すると続きから再開できる)。異常終了したときも再開する (最大 MAX_RESTARTS 回)。
# 使い方: tools/run_watchdog.sh <run ディレクトリ> <分> <学習コマンド...>
# 例:    tools/run_watchdog.sh runs/mp5_a 20 uv run python tools/train_mp.py --run runs/mp5_a --size 5 ...
# 出力は <run>/train.log に追記し、見張りの記録は <run>/watchdog.log に残す。

run=$1; stall_min=$2; shift 2
MAX_RESTARTS=${MAX_RESTARTS:-10}
mkdir -p "$run"
restarts=0
note() { echo "$(date '+%F %T') $*" >> "$run/watchdog.log"; }

while true; do
    note "start: $*"
    "$@" >> "$run/train.log" 2>&1 &
    pid=$!
    started=$(date +%s)
    prev=$started
    awake_since=$started
    stalled=0
    while kill -0 $pid 2>/dev/null; do
        sleep 60
        now=$(date +%s)
        # Mac がスリープしていた (蓋を閉じた等) と、時計だけが進んで学習は止まっていたことになる。
        # 停止とは見なさず、起きた時点から数え直す (スリープ中の学習は起きれば続きから動く)。
        if (( now - prev > 180 )); then
            note "system sleep detected ($(( now - prev )) s gap), stall timer reset"
            awake_since=$now
        fi
        prev=$now
        last=$awake_since
        if [[ -f "$run/log.jsonl" ]]; then
            m=$(stat -f %m "$run/log.jsonl")
            (( m > last )) && last=$m
        fi
        if (( now - last > stall_min * 60 )); then
            note "stalled for $(( (now - last) / 60 )) min, killing $pid"
            kill $pid; sleep 10; kill -9 $pid 2>/dev/null
            stalled=1
            break
        fi
    done
    wait $pid 2>/dev/null
    code=$?
    if (( !stalled && code == 0 )); then
        note "finished"
        exit 0
    fi
    restarts=$(( restarts + 1 ))
    note "exit code $code (stalled=$stalled), restart $restarts/$MAX_RESTARTS"
    if (( restarts > MAX_RESTARTS )); then
        note "too many restarts, giving up"
        exit 1
    fi
    sleep 30
done
