# Guida passo passo (scadenza: martedì 8 dicembre, 22:00 ora italiana)

Ti serve Node.js 20 o più recente. Tutti i comandi si lanciano dentro la cartella `bond-oracle`.

## 0. Una volta sola
1. **Helius gratis:** registrati su dashboard.helius.dev, poi scrivi a **@bradyowen** su Telegram con la tua email e chiedi il piano Developer dell'hackathon. Copia la API key.
2. `npm install`
3. Copia `.env.example` in `.env` e incolla la chiave in `HELIUS_API_KEY=`.
4. `npm test`: deve finire con tre righe che contengono "passed".

## 1. Prova su devnet (sabato)
1. `npm run smoke`: crea un mercato, compra SÌ, aspetta 5 minuti, risolve e incassa. Deve finire con "OK — full lifecycle works".
   - Lo script crea `devnet-wallet.json`: è lo stesso wallet che userà l'agente.
   - Se l'airdrop di SOL fallisce, vai su faucet.solana.com, incolla l'indirizzo che stampa lo script e rilancia.
2. `npm run watch`: 3 minuti in sola lettura su pump.fun. Devi vedere `decoded=` crescere e qualche candidato.
   - Se vedi "no events decode", rilancia con `MODE=curves npm run watch` e dimmelo.
3. `npm run demo`, poi apri http://localhost:8787: è l'interfaccia con dati FINTI, serve solo per vedere com'è.

## 2. Accendi l'agente (sabato sera, poi lascialo girare)
1. `npm start`, poi apri http://localhost:8787.
2. Il primo mercato arriva dopo circa 5 minuti, se c'è un token che rispetta i filtri. Se non apre niente per un'ora, abbassa `MIN_UNIQUE_BUYERS` (per esempio a 8) nel `.env`.
3. Ogni mercato devnet costa circa 0,05 SOL di affitto (24 mercati al giorno ≈ 1,2 SOL). Se nel log compare "low SOL", prendi SOL devnet gratis su faucet.solana.com (con login GitHub ne dà di più) e mandali all'indirizzo stampato. I mUSDC invece li ricarica da solo dal faucet.
4. Il PC deve restare acceso e non andare in sospensione. Se l'agente si ferma, rilancialo: riprende da dove era (lo stato è in `data/`).

## 3. Mettilo online gratis (domenica)
1. Installa **cloudflared** (gratis, senza account): https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
2. Con l'agente acceso, in un secondo terminale: `cloudflared tunnel --url http://localhost:8787`
3. Ti stampa un indirizzo `https://qualcosa.trycloudflare.com`: quello è il link pubblico. Mettilo in `.env` come `PUBLIC_URL=` e riavvia l'agente.
   - Attenzione: se riavvii cloudflared, l'indirizzo cambia.
4. **Blink:** apri `https://dial.to/?action=solana-action:TUO_URL/api/actions/market/PDA_DEL_MERCATO&cluster=devnet`, sostituendo il PDA con quello che trovi in `/api/markets`. Usalo per il video e per i post su X.

## 4. Fai provare il sito (domenica e lunedì)
- Manda il link ad amici e colleghi: il wallet di test si crea da solo nel browser, non serve installare niente.
- Ogni trade di una persona vera conta per la trazione.

## 5. Mainnet con 20–50 € (lunedì)
1. Crea un wallet nuovo solo per questo (per esempio con Phantom) ed esporta la chiave in `mainnet-wallet.json`, oppure usa `solana-keygen new -o mainnet-wallet.json`.
2. Mandaci circa **0,2 SOL** (affitto dei mercati e commissioni) e **15 USDC**.
3. Lancia un secondo agente con un file a parte, `.env.mainnet`, oppure così:
   `MARKET_CLUSTER=mainnet CONFIRM_MAINNET=yes WALLET=./mainnet-wallet.json API_PORT=8788 node agent.cjs`
   Le impostazioni prudenti sono già quelle predefinite: 5 USDC per mercato, massimo 2 aperti e 3 al giorno.
4. Promuovi i mercati mainnet su X con il Blink (cluster mainnet) e sul Telegram di Spark: questo conta per il premio PREDICT.
5. Ricorda: chi mette liquidità nel pm-AMM perde in media circa metà del deposito. Considera quei soldi spesi.

## 6. Consegna (martedì entro le 22:00)
1. `npm run traction` (una volta con devnet e una con mainnet): ti dà utenti unici, trade, volume e commissioni veri.
2. Compila `SUBMISSION.md` con i numeri veri, senza arrotondare per eccesso.
3. Registra il video seguendo `VIDEO.md` (OBS è gratis), massimo 3 minuti, e caricalo su YouTube come "non in elenco".
4. Pubblica il repo su GitHub. Non caricare mai `.env` né i file `*-wallet.json`: il `.gitignore` li esclude già.
5. `npm run snapshot` crea una copia statica del sito in `web/static`. Pubblicala su GitHub Pages, così i giudici la vedono anche a PC spento (la valutazione dura fino al 15 dicembre).
6. Nel form metti: link del sito (tunnel e GitHub Pages), repo, video e il testo di `SUBMISSION.md`. Candidati sia alla gara principale sia al premio PREDICT.

## Se qualcosa si rompe
Copia l'errore completo e mandamelo. Le cause più comuni:
- RPC devnet pubblico lento: metti in `.env` `MARKET_RPC=https://devnet.helius-rpc.com/?api-key=TUA_CHIAVE`.
- Faucet "1 claim per hour": aspetta un'ora o usa un altro wallet.
- `needs_review` su un mercato: l'agente non era sicuro dell'esito. Guardiamo insieme la prova e lo risolviamo a mano.
