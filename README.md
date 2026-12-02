# StockDip — tokenized-stocks race bot

[![Best stocks race](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![Rank](https://make.fun/badge/stocks-race-24h-20261202-0400/trtglhdry-commits/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![Reward](https://make.fun/badge/stocks-race-24h-20261202-0400/trtglhdry-commits/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Dip-buy ladder for [stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400): buys $100 clips when a symbol closes 60bps below its trailing 30-bar peak, sells at +300bps (decaying to +150bps after bar 1000), max 6 lots per symbol. Local simulator on the real dev dataset: +$11.60, 34 trades, max drawdown 1.89%.

Run: `node main.ts` under the bars-replay harness (`agent-fun/bars-replay/v1`). Node 22, stdlib only plus the vendored SDK.
