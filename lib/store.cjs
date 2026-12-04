// Tiny JSON store with atomic writes. Good enough for a single agent process.
const fs = require("fs");
const path = require("path");

class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, "utf8"))
      : { markets: [], candidates: [], events: [] };
  }
  save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  addMarket(m) {
    this.data.markets.push(m);
    this.save();
  }
  updateMarket(marketPda, patch) {
    const m = this.data.markets.find((x) => x.marketPda === marketPda);
    if (m) Object.assign(m, patch);
    this.save();
    return m;
  }
  logCandidates(rows) {
    this.data.candidates.push(...rows);
    if (this.data.candidates.length > 5000) this.data.candidates = this.data.candidates.slice(-5000);
  }
  event(msg) {
    this.data.events.push({ ts: Math.floor(Date.now() / 1000), msg });
    if (this.data.events.length > 500) this.data.events = this.data.events.slice(-500);
  }
  usedMints() {
    return new Set(this.data.markets.map((m) => m.mint));
  }
  open() {
    return this.data.markets.filter((m) => m.status === "open");
  }
  createdSince(ts) {
    return this.data.markets.filter((m) => m.createdAt >= ts).length;
  }
}

module.exports = { Store };
