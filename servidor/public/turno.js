(function () {
  "use strict";
  // Os totais vêm prontos do servidor; esta página só desenha.
  const LIVE_FRESH_S = 5;
  const FULL_HOUR_SAMPLES = 3240;
  const THEME_KEY = "monitor-energia-theme";
  const $ = (id) => document.getElementById(id);

  let DATA = JSON.parse($("energy-data").textContent);
  let series = { hour_start: null, points: [] };
  // De onde vêm os dados: servidor próprio ou o MonitorEnergia.exe deste computador.
  let source = {
    refresh: () => fetch("/api/state", { cache: "no-store" }).then((r) => r.json()),
    onLive: (message) => message,
    exportCsv: (range) => { location.href = "/api/export.csv?range=" + range; },
  };
  const ui = {
    period: "7d",
    range: "today",
    visible: { cpu: true, gpu: true, base: true },
    dayHour: null,
    clockLabel: "",
  };

  const nf = (d) =>
    new Intl.NumberFormat("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const f0 = nf(0), f1 = nf(1), f2 = nf(2), f4 = nf(4);
  const isNum = (v) => typeof v === "number" && isFinite(v);
  // Sem tarifa, o painel fala em kWh em vez de repetir "sem tarifa" por toda parte.
  const priced = () => !!DATA.tariff_today;
  const watts = (v) => (isNum(v) ? f1.format(v) + " W" : "sem leitura");
  const money = (v) => (isNum(v) ? "R$ " + f2.format(v) : "sem tarifa");
  const pad = (n) => String(n).padStart(2, "0");
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // Só toca no DOM quando o conteúdo muda: mantém foco e leitura sob o mouse.
  const painted = new Map();
  function html(id, value) {
    if (painted.get(id) === value) return;
    painted.set(id, value);
    $(id).innerHTML = value;
  }
  const text = (id, value) => html(id, esc(value));

  const now = () => new Date(DATA.generated_at);
  const dateKey = (iso) => iso.slice(0, 10);
  const hourOf = (iso) => Number(iso.slice(11, 13));
  const shortDate = (key) => key.slice(8, 10) + "/" + key.slice(5, 7);
  const liveAge = () =>
    DATA.live && DATA.live.updated_at
      ? Math.max(0, (Date.now() - new Date(DATA.live.updated_at).getTime()) / 1000)
      : null;
  function ageText(s) {
    if (s < 120) return f0.format(s) + " s";
    if (s < 7200) return f0.format(s / 60) + " min";
    if (s < 172800) return f0.format(s / 3600) + " h";
    return f0.format(s / 86400) + " dias";
  }

  function liveHour() {
    const L = DATA.live, s = DATA.summary;
    if (!L || !s.hour_start) return null;
    return {
      hour_start: s.hour_start, live: true, samples: s.hour_samples,
      cpu_w: L.avg_cpu_w, gpu_w: L.avg_gpu_w, base_w: L.avg_base_w, total_w: s.hour_avg_w,
      max_w: s.hour_peak_w, energy_kwh: s.hour_kwh, cost_brl: s.hour_cost,
      ram_gb: L.avg_ram_gb, net_down_gb: L.net_down_gb_hour, net_up_gb: L.net_up_gb_hour,
      state: L.state,
    };
  }
  function allHours() {
    const live = liveHour();
    const closed = DATA.hours.filter((h) => !live || h.hour_start !== live.hour_start);
    return live ? closed.concat(live) : closed;
  }
  function todayByHour() {
    const key = dateKey(DATA.generated_at), out = {};
    allHours().forEach((h) => {
      if (dateKey(h.hour_start) === key) out[hourOf(h.hour_start)] = h;
    });
    return out;
  }
  const isPartial = (h) => !h.live && h.samples < FULL_HOUR_SAMPLES;
  function stateLabel(h) {
    if (h.live) return "em curso";
    const base = h.state === "idle" ? "ocioso" : h.state === "active" ? "em uso" : "sem estado";
    return isPartial(h) ? base + ", " + f0.format((h.samples / 3600) * 100) + "% da hora" : base;
  }

  /* ---------- resumo ---------- */
  // Quatro casas mostram o consumo subindo; as duas últimas ficam discretas.
  function precise(v) {
    const s = f4.format(v);
    return s.slice(0, -2) + '<span class="tail">' + s.slice(-2) + "</span>";
  }

  function renderStatus() {
    const age = liveAge();
    const fresh = age !== null && age <= LIVE_FRESH_S;
    $("status").classList.toggle("stale", !fresh);
    const d = now();
    text(
      "status-text",
      fresh
        ? "Ao vivo, " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds())
        : age === null
          ? "Coletor sem leitura"
          : "Sem leitura nova há " + ageText(age),
    );
    return fresh;
  }

  function renderNow() {
    const fresh = renderStatus();
    const L = DATA.live;
    const w = L ? L.now_total_w : null;
    $("now-w").classList.toggle("missing", !isNum(w) || !fresh);
    html("now-w", isNum(w) ? f1.format(w) + "<small>W</small>" : "sem leitura");
    const recent = ((L && L.recent_total_w) || []).filter(isNum).slice(-60);
    const min = Math.min(...recent), max = Math.max(...recent);
    const span = Math.max(5, max - min);
    html(
      "seismo",
      recent
        .map((v, i) =>
          `<i${fresh && i >= recent.length - 5 ? ' class="hot"' : ""} style="height:${f0.format(8 + ((v - min) / span) * 92)}%"></i>`)
        .join(""),
    );
    const parts = L
      ? [["CPU", L.now_cpu_w, "--cpu"], ["GPU", L.now_gpu_w, "--gpu"], ["Base", L.now_base_w, "--base"]]
      : [];
    html(
      "now-split",
      parts.filter((p) => isNum(p[1])).map((p) => `<i style="flex:${p[1].toFixed(1)};background:var(${p[2]})"></i>`).join(""),
    );
    html(
      "now-keys",
      parts.map((p) => `<span><i class="sw" style="background:var(${p[2]})"></i>${p[0]} <b>${watts(p[1])}</b></span>`).join(""),
    );
  }

  function compareLine(value, ref, label) {
    if (!isNum(ref) || ref < 0.01) return "";
    const diff = (value / ref - 1) * 100;
    const word = Math.abs(diff) < 1 ? "<b>No mesmo nível</b> " : `<b>${f0.format(Math.abs(diff))}% ${diff > 0 ? "acima" : "abaixo"}</b> `;
    return `<span>${word}${label}</span>`;
  }

  function renderToday() {
    const s = DATA.summary, c = DATA.insights.compare;
    html("today-kwh", precise(s.today_kwh) + "<small>kWh</small>");
    html("today-cost", isNum(s.today_cost) ? "R$ " + precise(s.today_cost) : priced() ? "sem tarifa" : "");
    const days = c.average_days;
    html(
      "today-compare",
      compareLine(s.today_kwh, c.yesterday_kwh, "de ontem até esta hora") +
        (days > 1 ? compareLine(s.today_kwh, c.average_kwh, `da média de ${days} dias`) : "") ||
        "<span>A comparação aparece a partir do segundo dia completo.</span>",
    );
  }

  function renderMonth() {
    const s = DATA.summary;
    const name = now().toLocaleString("pt-BR", { month: "long" });
    text("month-title", name.charAt(0).toUpperCase() + name.slice(1));
    text("month-since", s.month_since ? "medido desde " + shortDate(s.month_since) : "");
    if (!priced()) {
      html("month-cost", f2.format(s.month_kwh) + "<small>kWh</small>");
      $("budget").style.display = "none";
      html(
        "month-lines",
        (isNum(s.month_projection_kwh) ? `<span>Deve fechar em <b>${f1.format(s.month_projection_kwh)} kWh</b></span>` : "") +
          "<span>Informe o valor do kWh da sua conta para ver em reais.</span>",
      );
      return;
    }
    const cap = s.month_budget, proj = s.month_projection, spent = s.month_cost;
    html(
      "month-cost",
      isNum(spent) ? `<span style="font-size:.52em">R$ </span>${f2.format(spent)}` + (cap ? `<small>de R$ ${f0.format(cap)}</small>` : "") : "sem tarifa",
    );
    $("budget").style.display = cap ? "" : "none";
    if (cap) {
      const scale = Math.max(cap * 1.08, (proj || 0) * 1.04, spent || 0);
      const pct = (v) => clamp((v / scale) * 100, 0, 100).toFixed(1) + "%";
      $("bar-proj").style.width = pct(proj || 0);
      $("bar-spent").style.width = pct(spent || 0);
      $("bar-cap").style.left = pct(cap);
    }
    if (!isNum(proj)) {
      html("month-lines", "<span>A projeção aparece após 6 horas de medição.</span>");
      return;
    }
    const over = cap ? proj - cap : 0;
    html(
      "month-lines",
      `<span>Deve fechar em <b>${money(proj)}</b></span>` +
        (cap ? `<span${over > 0 ? ' class="hot"' : ""}>${money(Math.abs(over))} ${over > 0 ? "acima" : "abaixo"} do teto</span>` : ""),
    );
  }

  const ICONS = {
    disco: '<path d="M22 12H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M6 16h.01M10 16h.01"/>',
    ocioso: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    economia: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    orcamento: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
    memoria: '<rect x="5" y="5" width="14" height="14" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  };
  function renderAlerts() {
    const list = DATA.insights.alerts.slice(0, 3);
    html(
      "alerts",
      list
        .map((a) =>
          `<div class="alert ${a.level}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[a.kind] || ICONS.orcamento}</svg><div><b>${esc(a.title)}</b><span>${esc(a.detail)}</span></div></div>`)
        .join("") || '<span class="muted">Nada pedindo atenção agora.</span>',
    );
  }

  /* ---------- hora em curso ---------- */
  const C = 160, R_IN = 52, R_OUT = 98, R_RING = 108;
  function polar(deg, r) {
    const a = ((deg - 90) * Math.PI) / 180;
    return (C + Math.cos(a) * r).toFixed(1) + " " + (C + Math.sin(a) * r).toFixed(1);
  }
  function renderClock() {
    const s = DATA.summary, byHour = todayByHour(), cur = now().getHours();
    const points = series.hour_start === s.hour_start ? series.points : [];
    let top = 200;
    Object.values(byHour).forEach((h) => (top = Math.max(top, h.total_w || 0)));
    points.forEach((p) => (top = Math.max(top, p[1])));
    top = Math.ceil(top / 50) * 50;

    let ring = `<g fill="none" stroke="var(--line)"><circle cx="${C}" cy="${C}" r="${R_RING}"/><circle cx="${C}" cy="${C}" r="${R_IN}"/></g><path fill="none" stroke="var(--dim)" d="`;
    for (let m = 0; m < 60; m += 5) ring += `M${polar(m * 6, m % 15 ? 104 : 101)}L${polar(m * 6, R_RING)}`;
    ring += '"/>';
    for (let h = 0; h < 24; h++) {
      const rec = byHour[h], deg = h * 15;
      const len = rec ? 4 + clamp((rec.total_w || 0) / top, 0, 1) * 26 : 4;
      const label = pad(h) + ":00, " + (rec ? watts(rec.total_w) + ", " + stateLabel(rec) : h > cur ? "ainda não chegou" : "sem coleta");
      const color = rec ? (rec.live ? "--live" : "--base") : "--line";
      ring += `<g class="hour-hit" tabindex="-1" data-label="${esc(label)}"><path d="M${polar(deg, R_RING)}L${polar(deg, 140)}" stroke="transparent" stroke-width="17"/><path class="mark" d="M${polar(deg, R_RING)}L${polar(deg, R_RING + len)}" stroke="var(${color})" stroke-width="${rec ? 7 : 2}"/></g>`;
    }
    [0, 6, 12, 18].forEach((h) => {
      const p = polar(h * 15, 150).split(" ");
      ring += `<text x="${p[0]}" y="${(Number(p[1]) + 4).toFixed(1)}">${pad(h)}h</text>`;
    });
    html("clock-ring", ring);

    let trace = "";
    if (points.length) {
      const at = (p) => polar(p[0] / 10, R_IN + clamp(p[1] / top, 0, 1) * (R_OUT - R_IN));
      const line = points.map(at).join("L");
      const first = points[0][0] / 10, last = points[points.length - 1][0] / 10;
      trace =
        `<path fill="var(--live)" opacity=".13" d="M${line}L${polar(last, R_IN)}A${R_IN} ${R_IN} 0 ${last - first > 180 ? 1 : 0} 0 ${polar(first, R_IN)}Z"/>` +
        `<path fill="none" stroke="var(--live)" stroke-width="1.4" stroke-linejoin="round" d="M${line}"/>`;
      const tip = at(points[points.length - 1]).split(" ");
      trace += `<circle cx="${tip[0]}" cy="${tip[1]}" r="4" fill="var(--live)"/>`;
    }
    html("clock-trace", trace);

    text("clock-read", ui.clockLabel || (points.length ? "Traço da hora atual, um ponto por segundo" : "O traço começa na próxima leitura"));
    text("hour-range", s.hour_start ? `${pad(cur)}:00 até ${pad(cur)}:${pad(now().getMinutes())}` : "sem leitura");
    text("hour-kwh", isNum(s.hour_kwh) ? f4.format(s.hour_kwh) : "0,0000");
    text("hour-cost", isNum(s.hour_cost) ? "R$ " + f4.format(s.hour_cost) : "--");
    text("hour-avg", watts(s.hour_avg_w));
    text("hour-peak", watts(s.hour_peak_w));
    const refs = DATA.hours.slice(-12);
    text("hour-ref", refs.length ? watts(refs.reduce((a, h) => a + (h.total_w || 0), 0) / refs.length) : "sem dados");
  }

  /* ---------- dia ---------- */
  const DAY = { left: 38, right: 4, top: 10, bottom: 38 };
  function renderDay() {
    const box = $("day"), W = box.clientWidth, H = box.clientHeight;
    if (!W || !H || !DATA.insights) return;
    const byHour = todayByHour(), cur = now().getHours();
    const profile = DATA.insights.profile;
    let max = 100;
    Object.values(byHour).forEach((h) => (max = Math.max(max, h.total_w || 0)));
    profile.forEach((v) => (max = Math.max(max, v || 0)));
    const step = max > 300 ? 100 : 50;
    max = Math.ceil((max * 1.03) / step) * step;
    const slot = (W - DAY.left - DAY.right) / 24;
    const base = H - DAY.bottom;
    const y = (v) => base - (v / max) * (base - DAY.top);
    const x = (h) => DAY.left + h * slot;
    let out = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
    for (let v = 0; v <= max; v += step)
      out += `<path d="M${DAY.left} ${y(v).toFixed(1)}H${W - DAY.right}" stroke="var(${v ? "--grid" : "--rule"})"/><text x="${DAY.left - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`;
    const bw = Math.min(46, slot * 0.68);
    for (let h = 0; h < 24; h++) {
      const rec = byHour[h], left = x(h) + (slot - bw) / 2;
      if (ui.dayHour === h) out += `<rect x="${x(h).toFixed(1)}" y="${DAY.top}" width="${slot.toFixed(1)}" height="${base - DAY.top}" fill="var(--hover)"/>`;
      if (rec) {
        let acc = 0;
        ["base", "gpu", "cpu"].forEach((k) => {
          const v = rec[k + "_w"];
          if (!ui.visible[k] || !(v > 0)) return;
          out += `<rect x="${left.toFixed(1)}" y="${y(acc + v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y(acc) - y(acc + v)).toFixed(1)}" fill="var(--${k})"${rec.live ? ' opacity=".72"' : ""}/>`;
          acc += v;
        });
      }
      const strip = !rec ? "--track" : rec.live ? "--accent" : rec.state === "idle" ? "--idle" : rec.state === "active" ? "--cpu" : "--track";
      out += `<rect x="${(x(h) + 1).toFixed(1)}" y="${base + 5}" width="${(slot - 2).toFixed(1)}" height="6" fill="var(${strip})"/>`;
      if (h % (slot < 26 ? 6 : slot < 44 ? 3 : 2) === 0)
        out += `<text x="${(x(h) + slot / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle"${h === cur ? ' style="fill:var(--accent-text)"' : ""}>${pad(h)}h</text>`;
    }
    let ghost = "", pen = false;
    profile.forEach((v, h) => {
      if (!isNum(v)) { pen = false; return; }
      ghost += `${pen ? "L" : "M"}${x(h).toFixed(1)} ${y(v).toFixed(1)}H${(x(h) + slot).toFixed(1)}`;
      pen = true;
    });
    out += `<path d="${ghost}" fill="none" stroke="var(--ghost)" stroke-width="1.6" stroke-dasharray="4 4"/></svg>`;
    html("day", out);

    const s = DATA.summary, h = ui.dayHour;
    if (h === null) {
      text("day-read", s.today_top_hour ? `Média ${watts(s.today_avg_w)}. Maior hora: ${watts(s.today_top_hour_w)}, às ${s.today_top_hour}. Pico: ${watts(s.today_peak_w)}` : "Sem horas medidas hoje");
      return;
    }
    const rec = byHour[h];
    const usual = isNum(profile[h]) ? `. Costuma ser ${watts(profile[h])}` : "";
    text(
      "day-read",
      `${pad(h)}:00, ` +
        (rec
          ? `${watts(rec.total_w)}, ${isNum(rec.cost_brl) ? money(rec.cost_brl) : nf(3).format(rec.energy_kwh) + " kWh"}, ${stateLabel(rec)}. CPU ${watts(rec.cpu_w)}, GPU ${watts(rec.gpu_w)}`
          : h > cur ? "ainda não chegou" : "sem coleta") + usual,
    );
  }

  /* ---------- programas ---------- */
  function renderPrograms() {
    const all = DATA.insights.consumers[ui.range];
    const named = all.filter((p) => p.name !== "Outros");
    const list = named.slice(0, 7);
    const rest = all.filter((p) => !list.includes(p));
    if (rest.length) {
      const kwh = rest.reduce((a, p) => a + p.kwh, 0);
      const known = rest.every((p) => isNum(p.cost));
      list.push({ name: "Outros", label: "Outros programas", kwh, cost: known ? rest.reduce((a, p) => a + p.cost, 0) : null });
    }
    if (!list.length) {
      html("procs", '<span class="muted">Sem leitura de programas neste período.</span>');
      return;
    }
    // "Outros" soma dezenas de programas e não serve de escala para os demais.
    const top = Math.max(...(named.length ? named : list).map((p) => p.kwh));
    html(
      "procs",
      list
        .map((p, i) =>
          `<div class="proc"><span class="name" title="${esc(p.name)}">${esc(p.label)}</span><span class="val">${isNum(p.cost) ? money(p.cost) : nf(3).format(p.kwh) + " kWh"}<small>${isNum(p.avg_w) ? "média " + f0.format(p.avg_w) + " W" : f2.format(p.kwh) + " kWh"}</small></span><span class="bar"><i class="${p.name === "Outros" ? "soft" : i === 0 ? "hot" : ""}" style="width:${Math.min(100, (p.kwh / top) * 100).toFixed(1)}%"></i></span></div>`)
        .join(""),
    );
  }

  /* ---------- custo por dia ---------- */
  function renderDaily() {
    const box = $("daily"), W = box.clientWidth, H = box.clientHeight;
    if (!W || !H || !DATA.insights) return;
    const days = DATA.insights.daily;
    const inKwh = !days.some((d) => isNum(d.cost));
    text("daily-title", inKwh ? "Consumo por dia, em kWh" : "Custo por dia, em reais");
    const total = (d) => (inKwh ? d.kwh : d.cost), idleOf = (d) => (inKwh ? d.idle_kwh : d.idle_cost);
    const max = Math.max(0.5, ...days.map((d) => total(d) || 0));
    const base = H - 22, slot = W / Math.max(days.length, 7), bw = Math.min(76, slot * 0.7);
    const today = dateKey(DATA.generated_at);
    const hgt = (v) => (v / max) * (base - 22);
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Custo de cada dia em reais">`;
    days.forEach((d, i) => {
      const left = i * slot + (slot - bw) / 2, mid = i * slot + slot / 2;
      const cost = total(d) || 0, idle = Math.min(idleOf(d) || 0, cost);
      const isToday = d.date === today, known = isNum(idleOf(d));
      out += `<rect x="${left.toFixed(1)}" y="${(base - hgt(idle)).toFixed(1)}" width="${bw.toFixed(1)}" height="${hgt(idle).toFixed(1)}" fill="var(--idle)"/>`;
      out += `<rect x="${left.toFixed(1)}" y="${(base - hgt(cost)).toFixed(1)}" width="${bw.toFixed(1)}" height="${hgt(cost - idle).toFixed(1)}" ${known ? 'fill="var(--cpu)"' : 'fill="none" stroke="var(--dim)" stroke-width="1.5"'}/>`;
      out += `<text class="val" x="${mid.toFixed(1)}" y="${(base - hgt(cost) - 6).toFixed(1)}" text-anchor="middle">${isNum(total(d)) ? f2.format(total(d)) : "sem tarifa"}</text>`;
      out += `<text x="${mid.toFixed(1)}" y="${H - 5}" text-anchor="middle"${isToday ? ' style="fill:var(--accent-text)"' : ""}>${isToday ? "hoje" : shortDate(d.date)}</text>`;
    });
    $("daily-unknown").hidden = days.every((d) => isNum(idleOf(d)));
    html("daily", out + `<path d="M0 ${base + 0.5}H${W}" stroke="var(--rule)"/></svg>`);
  }

  /* ---------- saúde ---------- */
  function spark(values, color) {
    const v = (values || []).filter(isNum);
    if (v.length < 2) return "";
    const min = Math.min(...v), span = Math.max(1e-6, Math.max(...v) - min);
    const d = v.map((n, i) => `${((i / (v.length - 1)) * 200).toFixed(1)} ${(30 - ((n - min) / span) * 28).toFixed(1)}`).join("L");
    return `<svg viewBox="0 0 200 32" preserveAspectRatio="none" aria-hidden="true"><path d="M${d}" fill="none" stroke="var(${color})" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
  }
  function healthCell(name, value, unit, pct, hot, sparkHtml, notes) {
    return (
      `<div><div class="k">${name}</div><div class="v${isNum(value) ? "" : " missing"}">${isNum(value) ? (value >= 100 || unit === "%" ? f0 : f1).format(value) + `<small>${unit}</small>` : "--"}</div>` +
      `<div class="bar"${isNum(pct) ? "" : ' style="visibility:hidden"'}><i${hot ? ' class="hot"' : ""} style="width:${clamp(pct || 0, 0, 100).toFixed(1)}%"></i></div>` +
      `<div class="spark">${sparkHtml}</div>${notes.filter(Boolean).map((n) => `<p>${n}</p>`).join("")}</div>`
    );
  }
  function renderHealth() {
    const { memory: m, network: n, gpu: g, disk: d } = DATA.lanes;
    const t = DATA.insights.traffic;
    const used = isNum(d.free_gb) && d.total_gb > 0 ? (1 - d.free_gb / d.total_gb) * 100 : null;
    const gb = (v) => (v >= 100 ? f0 : f1).format(v) + " GB";
    html(
      "health",
      healthCell("Memória em uso", m.value_gb, "GB", m.pct, m.pct >= 90, spark(m.spark, "--cpu"), [
        isNum(m.pct) && `${f0.format(m.pct)}% de ${gb(m.total_gb)}`,
        m.biggest_name && `Maior: ${esc(m.biggest_name)}, ${gb(m.biggest_gb)}`,
      ]) +
        healthCell("Disco C livre", d.free_gb, "GB", used, used > 90, spark(d.spark, "--base"), [
          isNum(used) && `${f0.format(used)}% ocupado`,
          isNum(d.write_mbps) && `Escrita ${f1.format(d.write_mbps)} MB/s`,
        ]) +
        healthCell("Uso da GPU", g.util_pct, "%", g.util_pct, g.temp_c >= 83, spark(g.spark, "--gpu"), [
          isNum(g.temp_c) && `${f0.format(g.temp_c)} °C, ventoinha ${f0.format(g.fan_pct || 0)}%`,
          isNum(g.vram_gb) && `Vídeo: ${f1.format(g.vram_gb)} de ${f0.format(g.vram_total_gb || 0)} GB`,
        ]) +
        healthCell("Download agora", n.down_mbps, "MB/s", null, false, spark(n.spark, "--cpu"), [
          `Hoje: ${gb(t.today_down_gb)}`,
          `7 dias: ${gb(t.week_down_gb)}`,
        ]),
    );
  }

  /* ---------- histórico ---------- */
  function periodHours() {
    const hours = allHours(), today = dateKey(DATA.generated_at);
    if (ui.period === "all") return hours;
    if (ui.period === "today") return hours.filter((h) => dateKey(h.hour_start) === today);
    const from = Date.now() - (ui.period === "7d" ? 7 : 30) * 86400000;
    return hours.filter((h) => new Date(h.hour_start).getTime() >= from);
  }
  let ramp = [];
  function readRamp() {
    const cs = getComputedStyle(document.documentElement);
    ramp = [0, 1, 2, 3].map((i) => {
      const hex = cs.getPropertyValue("--heat-" + i).trim();
      return [1, 3, 5].map((p) => parseInt(hex.slice(p, p + 2), 16));
    });
  }
  function heatColor(v, min, max) {
    const t = clamp((v - min) / Math.max(40, max - min), 0, 1) * 3;
    const i = Math.min(2, Math.floor(t));
    return `rgb(${ramp[i].map((c, k) => Math.round(c + (ramp[i + 1][k] - c) * (t - i))).join(",")})`;
  }
  function renderHistory() {
    const rows = periodHours();
    const today = dateKey(DATA.generated_at), cur = now().getHours();
    const map = new Map(allHours().map((h) => [h.hour_start.slice(0, 13), h]));
    const started = dateKey(DATA.summary.started_at || DATA.generated_at);
    const limit = { today: 1, "7d": 7, "30d": 30, all: 60 }[ui.period];
    const days = [];
    for (let i = limit - 1; i >= 0; i--) {
      const key = new Date(Date.parse(today + "T12:00:00Z") - i * 86400000).toISOString().slice(0, 10);
      if (key >= started) days.push(key);
    }
    const vals = [...map.values()].map((h) => h.total_w || 0).sort((a, b) => a - b);
    const min = vals[0] || 0, max = vals[Math.floor(vals.length * 0.98)] || 200;
    let out = '<div class="h"></div>';
    for (let h = 0; h < 24; h++) out += `<div class="h">${h % 3 ? "" : pad(h)}</div>`;
    days.forEach((key) => {
      out += `<div>${key === today ? "hoje" : shortDate(key)}</div>`;
      for (let h = 0; h < 24; h++) {
        const rec = map.get(`${key}T${pad(h)}`);
        if (rec)
          out += `<div class="c${rec.live ? " now" : isPartial(rec) ? " partial" : ""}" style="background:${heatColor(rec.total_w || 0, min, max)}" title="${shortDate(key)} ${pad(h)}:00, ${watts(rec.total_w)}, ${stateLabel(rec)}"></div>`;
        else out += key === today && h > cur ? '<div class="future"></div>' : `<div class="none" title="${shortDate(key)} ${pad(h)}:00, sem coleta"></div>`;
      }
    });
    html("heat", out);

    const kwh = rows.reduce((a, h) => a + (h.energy_kwh || 0), 0);
    const samples = rows.reduce((a, h) => a + (h.samples || 0), 0);
    const cost = rows.every((h) => isNum(h.cost_brl)) ? rows.reduce((a, h) => a + h.cost_brl, 0) : null;
    const peak = rows.reduce((a, h) => Math.max(a, h.max_w || 0), 0);
    const stat = (k, v) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`;
    html("stats", stat("Energia", f2.format(kwh) + " kWh") + stat("Custo", priced() || isNum(cost) ? money(cost) : "--") + stat("Média ligado", samples ? watts((kwh * 3.6e6) / samples) : "sem dados") + stat("Pico", peak ? watts(peak) : "sem dados"));
    text("gaps", `Desde ${shortDate(started)}: ${f0.format(DATA.summary.all_hours)} horas medidas e ${f1.format(DATA.summary.missing_hours)} sem coleta. Listras marcam horas sem coleta; tracejado, horas incompletas.`);

    html(
      "tbody",
      rows.slice().reverse()
        .map((h) => {
          const key = dateKey(h.hour_start);
          const net = isNum(h.net_down_gb) ? f1.format(h.net_down_gb + (h.net_up_gb || 0)) + " GB" : "--";
          return `<tr${h.live ? ' class="now"' : ""}><td>${key === today ? "Hoje" : shortDate(key)}, ${pad(hourOf(h.hour_start))}:00</td><td>${watts(h.total_w)}</td><td>${watts(h.cpu_w)}</td><td>${watts(h.gpu_w)}</td><td>${isNum(h.ram_gb) ? f1.format(h.ram_gb) + " GB" : "--"}</td><td>${net}</td><td>${nf(3).format(h.energy_kwh || 0)} kWh</td><td>${isNum(h.cost_brl) ? money(h.cost_brl) : "--"}</td><td>${stateLabel(h)}</td></tr>`;
        })
        .join("") || '<tr><td colspan="9">Nenhuma hora neste período.</td></tr>',
    );
  }

  /* ---------- ciclo ---------- */
  function renderLive() {
    renderNow();
    renderToday();
    renderMonth();
    renderAlerts();
    renderClock();
    renderDay();
    renderPrograms();
    renderDaily();
    renderHealth();
  }
  function renderAll() {
    renderLive();
    renderHistory();
    text("help-base", f0.format(DATA.live && isNum(DATA.live.now_base_w) ? DATA.live.now_base_w : DATA.config.base_w));
    const t = DATA.tariff_today;
    text(
      "help-tariff",
      t && t.origin === "fixa"
        ? `Tarifa informada na instalação: R$ ${f4.format(t.final_rate_rspkwh)} por kWh.`
        : t && isNum(t.final_rate_rspkwh)
        ? `Tarifa residencial da Celesc de hoje: R$ ${f4.format(t.final_rate_rspkwh)} por kWh, com impostos e bandeira ${t.flag_level}.${t.origin === "cache" ? " Última tarifa conhecida." : ""}`
        : "Sem tarifa definida. Abra o MonitorEnergia para informar o valor do kWh da sua conta.",
    );
  }

  function addPoint(p) {
    if (!p) return;
    if (series.hour_start !== p.hour_start) series = { hour_start: p.hour_start, points: [] };
    const last = series.points[series.points.length - 1];
    if (last && last[0] === p.s) last[1] = p.w;
    else if (!last || p.s > last[0]) series.points.push([p.s, p.w]);
  }
  function refreshState() {
    return source.refresh()
      .then((d) => {
        DATA = d;
        series = d.hour_series || series;
        renderAll();
      })
      .catch(() => {});
  }
  function applyLive(message) {
    const p = source.onLive(message);
    const turned = DATA.live && p.live && DATA.live.hour_start !== p.live.hour_start;
    Object.assign(DATA, {
      generated_at: p.generated_at, live: p.live, summary: p.summary,
      lanes: p.lanes, insights: p.insights, tariff_today: p.tariff_today,
    });
    if (p.hour_series) series = p.hour_series;
    addPoint(p.hour_point);
    renderLive();
    // A hora fechada chega ao banco instantes depois da virada.
    if (turned) [3000, 30000].forEach((ms) => setTimeout(refreshState, ms));
  }

  function press(group, button) {
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
  }
  $("periods").addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    ui.period = b.dataset.period;
    press($("periods"), b);
    renderHistory();
  });
  $("proc-tabs").addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    ui.range = b.dataset.range;
    press($("proc-tabs"), b);
    renderPrograms();
  });
  $("day-keys").addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const k = b.dataset.series;
    ui.visible[k] = !ui.visible[k];
    b.setAttribute("aria-pressed", String(ui.visible[k]));
    renderDay();
  });
  $("export-csv").addEventListener("click", () => {
    source.exportCsv(ui.period);
  });
  $("help-open").addEventListener("click", () => $("help").showModal());
  $("help-close").addEventListener("click", () => $("help").close());
  $("theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    readRamp();
    renderHistory();
  });

  function pickHour(h) {
    if (h === ui.dayHour) return;
    ui.dayHour = h;
    renderDay();
  }
  const day = $("day");
  day.addEventListener("pointermove", (ev) => {
    const r = day.getBoundingClientRect();
    const h = Math.floor((ev.clientX - r.left - DAY.left) / ((r.width - DAY.left - DAY.right) / 24));
    pickHour(h >= 0 && h < 24 ? h : null);
  });
  day.addEventListener("pointerleave", () => pickHour(null));
  day.addEventListener("blur", () => pickHour(null));
  day.addEventListener("keydown", (ev) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
    if (!move) return;
    ev.preventDefault();
    pickHour(clamp((ui.dayHour === null ? now().getHours() - move : ui.dayHour) + move, 0, 23));
  });
  $("clock-ring").addEventListener("pointerover", (ev) => {
    const g = ev.target.closest(".hour-hit");
    ui.clockLabel = g ? g.dataset.label : "";
    renderClock();
  });
  $("clock-ring").addEventListener("pointerleave", () => {
    ui.clockLabel = "";
    renderClock();
  });
  new ResizeObserver(() => {
    renderDay();
    renderDaily();
  }).observe($("day"));

  function startLiveUpdates() {
    let poll = null;
    const es = new EventSource("/api/live");
    es.onmessage = (ev) => applyLive(JSON.parse(ev.data));
    es.onopen = () => {
      clearInterval(poll);
      poll = null;
    };
    es.onerror = () => {
      if (poll) return;
      poll = setInterval(() => {
        fetch("/api/live", { cache: "no-store" }).then((r) => r.json()).then(applyLive).catch(() => {});
      }, 1000);
    };
    setInterval(() => {
      const age = liveAge();
      if (age === null || age > LIVE_FRESH_S) renderNow();
    }, 1000);
    setInterval(renderHistory, 60000);
  }

  async function start() {
    if (DATA.mode === "local") {
      source = await (await import("/local.mjs")).connect();
      DATA = await source.refresh();
    }
    series = DATA.hour_series || series;
    readRamp();
    renderAll();
    startLiveUpdates();
    // Logo após a instalação, a tarifa oficial ainda pode estar sendo baixada.
    if (DATA.config.tariff_mode === "celesc" && !DATA.tariff_today) {
      const wait = setInterval(() => (DATA.tariff_today ? clearInterval(wait) : refreshState()), 30000);
    }
  }
  start().catch(() => {
    $("status").classList.add("stale");
    $("status-text").textContent = "Não consegui ler os dados. Recarregue a página em alguns segundos.";
  });
})();
