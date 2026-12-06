/**
 * 라이즈세무회계 - 다주택자 양도소득세 · 종합부동산세 시뮬레이터 엔진
 * - 2026년 세법개정 다주택자 양도세 중과율 반영:
 *   2027년: 2주택 +5%p / 3주택 이상 +10%p
 *   2028년: 2주택 +10%p / 3주택 이상 +15%p
 *   2029년 이후: 2주택 +20%p / 3주택 이상 +30%p
 * - 동일 연도 다주택 매도 시 양도소득 합산과세 반영
 * - 연도별 6월 1일 과세기준일 기준 종합부동산세 연동 계산
 */

(function () {
  'use strict';

  const SLOTS = [
    { id: 'hold', label: '보유 유지 (미매도)', badge: '보유', desc: '매도하지 않고 계속 보유' },
    { id: '2027', label: '2027년 매도', badge: '중과 +5%p / +10%p', desc: '2주택 +5%p · 3주택+ +10%p' },
    { id: '2028', label: '2028년 매도', badge: '중과 +10%p / +15%p', desc: '2주택 +10%p · 3주택+ +15%p' },
    { id: '2029', label: '2029년 이후 매도', badge: '중과 +20%p / +30%p', desc: '2주택 +20%p · 3주택+ +30%p' }
  ];

  // 기본세율 구간 (단위: 원) - 소득세법 제55조
  const INCOME_TAX_BRACKETS = [
    { limit: 14_000_000, rate: 0.06, deduction: 0 },
    { limit: 50_000_000, rate: 0.15, deduction: 1_260_000 },
    { limit: 88_000_000, rate: 0.24, deduction: 5_760_000 },
    { limit: 150_000_000, rate: 0.35, deduction: 15_440_000 },
    { limit: 300_000_000, rate: 0.38, deduction: 19_940_000 },
    { limit: 500_000_000, rate: 0.40, deduction: 25_940_000 },
    { limit: 1_000_000_000, rate: 0.42, deduction: 35_940_000 },
    { limit: Infinity, rate: 0.45, deduction: 65_940_000 }
  ];

  // 종부세 2026년 현행 2주택 이하 세율 (0.5% ~ 2.7%)
  const COMP_TAX_2026_UNDER2 = [
    { limit: 300_000_000, rate: 0.005, deduction: 0 },
    { limit: 600_000_000, rate: 0.007, deduction: 600_000 },
    { limit: 1_200_000_000, rate: 0.010, deduction: 2_400_000 },
    { limit: 2_500_000_000, rate: 0.013, deduction: 6_000_000 },
    { limit: 5_000_000_000, rate: 0.015, deduction: 11_000_000 },
    { limit: 9_400_000_000, rate: 0.020, deduction: 36_000_000 },
    { limit: Infinity, rate: 0.027, deduction: 101_800_000 }
  ];

  // 종부세 2027년 2주택 이하 세율 (0.5% ~ 3.5%)
  const COMP_TAX_2027_UNDER2 = [
    { limit: 300_000_000, rate: 0.005, deduction: 0 },
    { limit: 600_000_000, rate: 0.007, deduction: 600_000 },
    { limit: 1_200_000_000, rate: 0.013, deduction: 4_200_000 },
    { limit: 2_500_000_000, rate: 0.015, deduction: 6_600_000 },
    { limit: 5_000_000_000, rate: 0.020, deduction: 19_100_000 },
    { limit: 9_400_000_000, rate: 0.027, deduction: 54_100_000 },
    { limit: Infinity, rate: 0.035, deduction: 129_300_000 }
  ];

  // 종부세 2027년 3주택 이상 세율 (현행 3주택 이상: 0.5% ~ 5.0%)
  const COMP_TAX_2027_3PLUS = [
    { limit: 300_000_000, rate: 0.005, deduction: 0 },
    { limit: 600_000_000, rate: 0.007, deduction: 600_000 },
    { limit: 1_200_000_000, rate: 0.010, deduction: 2_400_000 },
    { limit: 2_500_000_000, rate: 0.020, deduction: 14_400_000 },
    { limit: 5_000_000_000, rate: 0.030, deduction: 39_400_000 },
    { limit: 9_400_000_000, rate: 0.040, deduction: 89_400_000 },
    { limit: Infinity, rate: 0.050, deduction: 183_400_000 }
  ];

  // 종부세 2028년 이후 세율 (주택 수 무관: 0.5% ~ 5.0%)
  const COMP_TAX_2028_PLUS = [
    { limit: 300_000_000, rate: 0.005, deduction: 0 },
    { limit: 600_000_000, rate: 0.007, deduction: 600_000 },
    { limit: 1_200_000_000, rate: 0.013, deduction: 4_200_000 },
    { limit: 2_500_000_000, rate: 0.020, deduction: 12_600_000 },
    { limit: 5_000_000_000, rate: 0.030, deduction: 37_600_000 },
    { limit: 9_400_000_000, rate: 0.040, deduction: 87_600_000 },
    { limit: Infinity, rate: 0.050, deduction: 181_600_000 }
  ];

  // 지방세법 주택분 재산세 표준세율 (종부세 재산세 공제액 산출용)
  const PROPERTY_TAX_BRACKETS = [
    { limit: 60_000_000, rate: 0.001, deduction: 0 },
    { limit: 150_000_000, rate: 0.0015, deduction: 30_000 },
    { limit: 300_000_000, rate: 0.0025, deduction: 180_000 },
    { limit: Infinity, rate: 0.004, deduction: 630_000 }
  ];

  // 다주택자 양도세 중과 가산세율 (2026 세법개정 확정 기준)
  const SURCHARGE_BY_YEAR = {
    '2027': { two: 0.05, threePlus: 0.10 },
    '2028': { two: 0.10, threePlus: 0.15 },
    '2029': { two: 0.20, threePlus: 0.30 }
  };

  let properties = [];

  let nextId = 1;
  let editingId = null;
  let lastSimulation = null;

  document.addEventListener('DOMContentLoaded', () => {
    bindFormEvents();
    renderPropertyList();
    renderBoard();
    runSimulation();
  });

  function bindFormEvents() {
    const form = document.getElementById('prop-form');
    const submitBtn = document.getElementById('prop-submit-btn');
    const cancelEditBtn = document.getElementById('cancel-edit-btn');
    const calcBtn = document.getElementById('calc-btn');
    const exportBtn = document.getElementById('export-json-btn');
    const exportExcelBtn = document.getElementById('export-excel-btn');
    const importBtn = document.getElementById('import-json-btn');
    const importInput = document.getElementById('import-file-input');
    const clearBtn = document.getElementById('clear-all-btn');

    // 3자리마다 콤마 자동 입력
    document.querySelectorAll('.money-input').forEach((input) => {
      input.addEventListener('input', () => {
        const digits = input.value.replace(/[^\d]/g, '');
        input.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
      });
    });

    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const parseMoney = (id) => Number(document.getElementById(id).value.replace(/[^\d]/g, '') || 0);
        const name = document.getElementById('f-name').value.trim() || `주택 ${nextId}`;
        const acqPrice = parseMoney('f-acq');
        const sellPrice = parseMoney('f-sell');
        const pubPrice = parseMoney('f-pub');
        const holdYears = Math.max(0, Number(document.getElementById('f-hold').value || 0));
        const resideYears = Math.max(0, Number(document.getElementById('f-reside').value || 0));
        const isRegulated = document.getElementById('f-reg').checked;
        const isJoint = document.getElementById('f-joint').checked;
        const isLongRental = document.getElementById('f-rental').checked;

        if (editingId) {
          const target = properties.find((p) => p.id === editingId);
          if (target) {
            target.name = name;
            target.acqPrice = acqPrice;
            target.sellPrice = sellPrice;
            target.pubPrice = pubPrice;
            target.holdYears = holdYears;
            target.resideYears = resideYears;
            target.isRegulated = isRegulated;
            target.isJoint = isJoint;
            target.isLongRental = isLongRental;
          }
          editingId = null;
          if (submitBtn) submitBtn.textContent = '+ 주택 추가하기';
          if (cancelEditBtn) cancelEditBtn.style.display = 'none';
        } else {
          properties.push({
            id: `p${nextId++}`,
            name,
            acqPrice,
            sellPrice,
            pubPrice,
            holdYears,
            resideYears,
            isRegulated,
            isJoint,
            isLongRental,
            slot: 'hold',
            beforeJune1: true
          });
        }

        form.reset();
        document.getElementById('f-reg').checked = true;
        renderPropertyList();
        renderBoard();
        runSimulation();
      });
    }

    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => {
        editingId = null;
        if (form) form.reset();
        document.getElementById('f-reg').checked = true;
        if (submitBtn) submitBtn.textContent = '+ 주택 추가하기';
        cancelEditBtn.style.display = 'none';
      });
    }

    if (calcBtn) {
      calcBtn.addEventListener('click', () => {
        runSimulation();
        const resEl = document.getElementById('sim-results');
        if (resEl) resEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        // 순수하게 입력된 보유주택 목록 정보만 저장
        const pureList = properties.map((p) => ({
          name: p.name,
          acqPrice: p.acqPrice,
          sellPrice: p.sellPrice,
          pubPrice: p.pubPrice,
          holdYears: p.holdYears,
          resideYears: p.resideYears,
          isRegulated: p.isRegulated,
          isJoint: p.isJoint,
          isLongRental: p.isLongRental
        }));
        const payload = JSON.stringify({ version: 1, savedAt: new Date().toISOString(), properties: pureList }, null, 2);
        const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const dateStr = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `라이즈_보유주택목록_${dateStr}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      });
    }

    if (exportExcelBtn) {
      exportExcelBtn.addEventListener('click', () => {
        if (!lastSimulation) runSimulation();
        exportResultToExcel(lastSimulation);
      });
    }

    if (importBtn && importInput) {
      importBtn.addEventListener('click', () => {
        importInput.value = '';
        importInput.click();
      });

      importInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(String(reader.result || '{}'));
            const list = Array.isArray(parsed) ? parsed : parsed.properties;
            if (!Array.isArray(list)) {
              throw new Error('올바른 보유주택 파일 형식이 아닙니다.');
            }
            properties = list.map((item, idx) => ({
              id: `p${idx + 1}`,
              name: String(item.name || `주택 ${idx + 1}`),
              acqPrice: Number(item.acqPrice || 0),
              sellPrice: Number(item.sellPrice || 0),
              pubPrice: Number(item.pubPrice || 0),
              holdYears: Math.max(0, Number(item.holdYears || 0)),
              resideYears: Math.max(0, Number(item.resideYears || 0)),
              isRegulated: Boolean(item.isRegulated),
              isJoint: Boolean(item.isJoint),
              isLongRental: Boolean(item.isLongRental),
              slot: 'hold',
              beforeJune1: true
            }));
            nextId = properties.length + 1;
            renderPropertyList();
            renderBoard();
            runSimulation();
          } catch (err) {
            alert('파일을 불러오지 못했습니다. 라이즈세무회계 시뮬레이터에서 저장한 .json 파일인지 확인해 주세요.');
          }
        };
        reader.readAsText(file, 'utf-8');
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        properties = [];
        renderPropertyList();
        renderBoard();
        runSimulation();
      });
    }
  }

  function renderPropertyList() {
    const tbody = document.getElementById('prop-table-body');
    if (!tbody) return;

    if (!properties.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color: var(--ink-muted); padding: 28px;">등록된 주택이 없습니다. 위 입력창에서 주택을 추가해 주세요.</td></tr>`;
      return;
    }

    tbody.innerHTML = properties.map((p) => `
      <tr>
        <td>
          <strong>${escapeHtml(p.name)}</strong>
          <div style="font-size:12px; color: var(--ink-muted);">
            ${p.isRegulated ? '조정지역' : '비조정'} · ${p.isJoint ? '공동명의' : '단독명의'}${p.isLongRental ? ' · <span style="color:var(--brand); font-weight:600;">장기임대(8년)</span>' : ''}
          </div>
        </td>
        <td>${formatWon(p.acqPrice)}</td>
        <td>${formatWon(p.sellPrice)}</td>
        <td>${formatWon(p.pubPrice)}</td>
        <td>보유 ${p.holdYears}년 / 거주 ${p.resideYears}년</td>
        <td>${formatSlotLabel(p.slot)}</td>
        <td style="white-space: nowrap;">
          <button type="button" class="btn-edit-prop" data-edit-id="${p.id}">편집</button>
          <button type="button" class="btn-del-prop" data-del-id="${p.id}">삭제</button>
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('[data-edit-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = properties.find((item) => item.id === btn.dataset.editId);
        if (!p) return;
        editingId = p.id;
        document.getElementById('f-name').value = p.name;
        document.getElementById('f-acq').value = p.acqPrice ? p.acqPrice.toLocaleString('ko-KR') : '';
        document.getElementById('f-sell').value = p.sellPrice ? p.sellPrice.toLocaleString('ko-KR') : '';
        document.getElementById('f-pub').value = p.pubPrice ? p.pubPrice.toLocaleString('ko-KR') : '';
        document.getElementById('f-hold').value = p.holdYears;
        document.getElementById('f-reside').value = p.resideYears;
        document.getElementById('f-reg').checked = Boolean(p.isRegulated);
        document.getElementById('f-joint').checked = Boolean(p.isJoint);
        document.getElementById('f-rental').checked = Boolean(p.isLongRental);

        const submitBtn = document.getElementById('prop-submit-btn');
        const cancelEditBtn = document.getElementById('cancel-edit-btn');
        if (submitBtn) submitBtn.textContent = '수정 완료';
        if (cancelEditBtn) cancelEditBtn.style.display = 'inline-flex';
        document.getElementById('prop-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    tbody.querySelectorAll('[data-del-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.delId;
        if (editingId === id) {
          editingId = null;
          document.getElementById('prop-form')?.reset();
          document.getElementById('f-reg').checked = true;
          const submitBtn = document.getElementById('prop-submit-btn');
          const cancelEditBtn = document.getElementById('cancel-edit-btn');
          if (submitBtn) submitBtn.textContent = '+ 주택 추가하기';
          if (cancelEditBtn) cancelEditBtn.style.display = 'none';
        }
        properties = properties.filter((p) => p.id !== id);
        renderPropertyList();
        renderBoard();
        runSimulation();
      });
    });
  }

  function renderBoard() {
    const board = document.getElementById('sell-board');
    if (!board) return;

    const holdSlot = SLOTS.find((s) => s.id === 'hold');
    const sellSlots = SLOTS.filter((s) => s.id !== 'hold');

    const renderSlotCol = (slot) => {
      const items = properties.filter((p) => p.slot === slot.id);
      return `
        <div class="slot-col" data-slot="${slot.id}">
          <div class="slot-header">
            <div>
              <h3>${slot.label}</h3>
              <span>${slot.desc}</span>
            </div>
            <span class="slot-count">${items.length}채</span>
          </div>
          <div class="slot-dropzone" data-dropzone="${slot.id}">
            ${items.length === 0
              ? `<div class="slot-empty">여기로 주택을 드래그하거나<br/>카드 버튼을 눌러 배치하세요</div>`
              : items.map((p) => renderBoardCard(p, slot.id)).join('')}
          </div>
        </div>
      `;
    };

    board.innerHTML = `
      <div class="board-group-label">보유 유지 (비매도)</div>
      <div class="hold-slot-wrap">
        ${renderSlotCol(holdSlot)}
      </div>
      <div class="board-group-label sell-label">매도 예정 슬롯 (연도별 양도세 중과 및 합산과세 적용)</div>
      <div class="sell-board">
        ${sellSlots.map(renderSlotCol).join('')}
      </div>
    `;

    // Drag & Drop 이벤트
    board.querySelectorAll('.prop-drag-card').forEach((card) => {
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', card.dataset.propId);
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
      });
    });

    board.querySelectorAll('.slot-dropzone').forEach((zone) => {
      zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        zone.classList.add('drag-over');
      });
      zone.addEventListener('dragleave', () => {
        zone.classList.remove('drag-over');
      });
      zone.addEventListener('drop', (e) => {
        e.preventDefault();
        zone.classList.remove('drag-over');
        const propId = e.dataTransfer.getData('text/plain');
        const targetSlot = zone.dataset.dropzone;
        movePropertyToSlot(propId, targetSlot);
      });
    });

    // 모바일/클릭 이동 버튼 및 6월1일 기준일 토글
    board.querySelectorAll('[data-move-to]').forEach((btn) => {
      btn.addEventListener('click', () => {
        movePropertyToSlot(btn.dataset.propId, btn.dataset.moveTo);
      });
    });

    board.querySelectorAll('[data-june-toggle]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const prop = properties.find((p) => p.id === sel.dataset.juneToggle);
        if (prop) {
          prop.beforeJune1 = e.target.value === 'before';
        }
      });
    });
  }

  function renderBoardCard(p, currentSlot) {
    const juneControl = currentSlot !== 'hold' ? `
      <div class="june-row">
        <label>매도 시점(종부세 기준):</label>
        <select data-june-toggle="${p.id}">
          <option value="before" ${p.beforeJune1 ? 'selected' : ''}>6월 1일 이전 (당해 종부세 제외)</option>
          <option value="after" ${!p.beforeJune1 ? 'selected' : ''}>6월 1일 이후 (당해 종부세 포함)</option>
        </select>
      </div>
    ` : '';

    const quickBtns = SLOTS.map((s) => {
      const active = s.id === currentSlot ? ' active' : '';
      const short = s.id === 'hold' ? '유지' : s.id === '2029' ? '29년+' : `${s.id.slice(2)}년`;
      return `<button type="button" class="slot-pill${active}" data-prop-id="${p.id}" data-move-to="${s.id}">${short}</button>`;
    }).join('');

    return `
      <div class="prop-drag-card" draggable="true" data-prop-id="${p.id}">
        <div class="prop-card-top">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="drag-handle" title="드래그하여 이동">⋮⋮</span>
        </div>
        <div class="prop-card-meta">
          양도가 ${formatWon(p.sellPrice)} · 차익 ${formatWon(Math.max(0, p.sellPrice - p.acqPrice))}
        </div>
        ${juneControl}
        <div class="slot-pill-row">${quickBtns}</div>
      </div>
    `;
  }

  function movePropertyToSlot(propId, targetSlot) {
    const prop = properties.find((p) => p.id === propId);
    if (!prop || !targetSlot) return;
    prop.slot = targetSlot;
    renderPropertyList();
    renderBoard();
  }

  // =========================================================================
  // 세금 계산 로직
  // =========================================================================
  function calcProgressiveTax(taxBaseWon, brackets) {
    if (taxBaseWon <= 0) return { tax: 0, rate: 0 };
    for (const b of brackets) {
      if (taxBaseWon <= b.limit) {
        return {
          tax: Math.max(0, Math.round(taxBaseWon * b.rate - b.deduction)),
          rate: b.rate
        };
      }
    }
    return { tax: 0, rate: 0 };
  }

  function getLongTermRateNormal(holdYears, yr) {
    if (holdYears < 3) return 0;
    if (yr === '2027') return Math.min(0.30, holdYears * 0.02); // 27년: 보유 연 2% (최대 30%)
    if (yr === '2028') return Math.min(0.15, holdYears * 0.01); // 28년: 보유 연 1% (최대 15%)
    return 0; // 29년 이후: 없음
  }

  function getLongTermRateOneHouse(holdYears, resideYears, yr) {
    if (holdYears < 3) return 0;
    const cappedHold = Math.min(10, holdYears);
    const cappedReside = resideYears >= 2 ? Math.min(10, resideYears) : 0;
    if (yr === '2027') {
      return Math.min(0.80, cappedHold * 0.04 + cappedReside * 0.04); // 보유 4% + 거주 4%
    }
    if (yr === '2028') {
      return Math.min(0.80, cappedHold * 0.02 + cappedReside * 0.06); // 보유 2% + 거주 6%
    }
    return Math.min(0.80, cappedReside * 0.08); // 29년 이후: 거주만 8%
  }

  function runSimulation() {
    const years = ['2027', '2028', '2029'];

    // 1. 연도별 양도소득세 계산
    const cgtResults = [];
    let totalCgtAll = 0;

    // 이미 이전 연도에 매도된 주택 ID 추적
    const soldBeforeYear = new Set();

    years.forEach((yr) => {
      const yearIdx = yr === '2027' ? 1 : yr === '2028' ? 2 : 3;
      // 동일 연도 여러 물건 매도 시 양도차익이 가장 큰 물건을 마지막에 매도하도록 오름차순 정렬
      const soldThisYear = properties
        .filter((p) => p.slot === yr)
        .sort((a, b) => (a.sellPrice - a.acqPrice) - (b.sellPrice - b.acqPrice));

      // 연도 시작 시점(매도 전) 남아있는 주택 수
      const remainingAtStart = properties.filter((p) => !soldBeforeYear.has(p.id));
      let countAtSale = remainingAtStart.length;

      if (soldThisYear.length === 0) {
        cgtResults.push({
          year: yr,
          countAtSale,
          items: [],
          totalTax: 0,
          localTax: 0,
          grandTotal: 0,
          note: '매도 예정 주택 없음'
        });
        return;
      }

      // 같은 해 여러 채 매도 시 합산과세를 위해 각 주택별 과세양도소득금액 계산
      // (보유주택 수가 줄어드는 순서 반영: 비조정/소형 먼저 or 입력 순서대로 차감)
      const itemDetails = [];
      let combinedTaxBaseWon = 0;
      let combinedSurchargeRate = 0;
      let anyHeavy = false;

      soldThisYear.forEach((p, idx) => {
        // 매도 시점 잔여 주택 수 (같은 해 순차 매도 반영)
        const housesHeldWhenSold = Math.max(1, countAtSale - idx);
        const effHold = p.holdYears + yearIdx;
        const effReside = p.resideYears;

        const gainWon = Math.max(0, p.sellPrice - p.acqPrice);
        const sellWon = p.sellPrice;

        let taxableGainWon = gainWon;
        let isOneHouseExempt = false;
        let ltRate = 0;
        let surchargeRate = 0;

        if (housesHeldWhenSold === 1 && effHold >= 2 && (!p.isRegulated || effReside >= 2)) {
          // 1세대 1주택 비과세 (12억원 초과분만 과세)
          isOneHouseExempt = true;
          if (sellWon <= 1_200_000_000) {
            taxableGainWon = 0;
          } else {
            taxableGainWon = Math.round(gainWon * ((sellWon - 1_200_000_000) / sellWon));
          }
          ltRate = getLongTermRateOneHouse(effHold, effReside, yr);
        } else if (p.isLongRental) {
          // 장기임대주택(8년) 특례: 27년 중과배제·장특공50% / 28년 중과·장특공30% / 29년+ 중과·장특공0%
          if (yr === '2027') {
            surchargeRate = 0;
            ltRate = 0.50;
          } else if (yr === '2028') {
            ltRate = 0.30;
            if (p.isRegulated && housesHeldWhenSold >= 2) {
              surchargeRate = housesHeldWhenSold === 2 ? SURCHARGE_BY_YEAR['2028'].two : SURCHARGE_BY_YEAR['2028'].threePlus;
              anyHeavy = true;
              combinedSurchargeRate = Math.max(combinedSurchargeRate, surchargeRate);
            }
          } else {
            ltRate = 0;
            if (p.isRegulated && housesHeldWhenSold >= 2) {
              surchargeRate = housesHeldWhenSold === 2 ? SURCHARGE_BY_YEAR['2029'].two : SURCHARGE_BY_YEAR['2029'].threePlus;
              anyHeavy = true;
              combinedSurchargeRate = Math.max(combinedSurchargeRate, surchargeRate);
            }
          }
        } else if (housesHeldWhenSold >= 2) {
          // 다주택자: 장기보유특별공제 무조건 배제
          ltRate = 0;
          if (p.isRegulated) {
            const rule = SURCHARGE_BY_YEAR[yr];
            surchargeRate = housesHeldWhenSold === 2 ? rule.two : rule.threePlus;
            anyHeavy = true;
            combinedSurchargeRate = Math.max(combinedSurchargeRate, surchargeRate);
          }
        } else {
          // 1주택 비과세 요건 미충족
          ltRate = getLongTermRateNormal(effHold, yr);
        }

        const ltCapWon = yr === '2028' ? 2_000_000_000 : yr === '2029' ? 1_000_000_000 : Infinity;
        const ltDeductionWon = Math.min(Math.round(taxableGainWon * ltRate), ltCapWon);
        const incomeAmountWon = Math.max(0, taxableGainWon - ltDeductionWon);

        // 공동명의(50:50)인 경우 인별 과세표준 분산 효과를 간략 반영하기 위해 지분 정보 표시
        const shareCount = p.isJoint ? 2 : 1;
        const basicDeductionWon = 2_500_000 * shareCount;
        const itemBaseWon = Math.max(0, incomeAmountWon - basicDeductionWon);

        combinedTaxBaseWon += itemBaseWon;

        itemDetails.push({
          name: p.name,
          housesHeldWhenSold,
          isOneHouseExempt,
          isLongRental: p.isLongRental,
          gainWon,
          taxableGainWon,
          ltRate,
          surchargeRate,
          isJoint: p.isJoint,
          itemBaseWon
        });

        soldBeforeYear.add(p.id);
      });

      // 합산 과세표준에 대한 산출세액 계산
      // (모두 공동명의인 경우 2인 분할 계산, 혼합/단독인 경우 합산 계산)
      const allJoint = itemDetails.every((d) => d.isJoint);
      let incomeTaxWon = 0;
      let appliedBaseRate = 0;

      if (allJoint && combinedTaxBaseWon > 0) {
        const halfBase = Math.round(combinedTaxBaseWon / 2);
        const res = calcProgressiveTax(halfBase, INCOME_TAX_BRACKETS);
        appliedBaseRate = res.rate;
        incomeTaxWon = (res.tax + Math.round(halfBase * combinedSurchargeRate)) * 2;
      } else if (combinedTaxBaseWon > 0) {
        const res = calcProgressiveTax(combinedTaxBaseWon, INCOME_TAX_BRACKETS);
        appliedBaseRate = res.rate;
        incomeTaxWon = res.tax + Math.round(combinedTaxBaseWon * combinedSurchargeRate);
      }

      const localTaxWon = Math.round(incomeTaxWon * 0.1);
      const grandTotalWon = incomeTaxWon + localTaxWon;
      totalCgtAll += grandTotalWon;

      cgtResults.push({
        year: yr,
        countAtSale,
        items: itemDetails,
        combinedTaxBaseWon,
        appliedBaseRate,
        combinedSurchargeRate,
        anyHeavy,
        totalTax: incomeTaxWon,
        localTax: localTaxWon,
        grandTotal: grandTotalWon,
        note: soldThisYear.length >= 2 ? '동일 연도 다주택 합산과세 적용' : ''
      });
    });

    // 2. 연도별 종합부동산세 계산 (매년 6월 1일 기준 보유 주택: 2026 현행 포함)
    const compYears = ['2026', '2027', '2028', '2029'];
    const compResults = [];
    let totalCompAll = 0;

    compYears.forEach((yr) => {
      const yrNum = Number(yr);
      // 해당 연도 6월 1일 기준 보유 중인 주택 필터링
      const heldOnJune1 = properties.filter((p) => {
        if (yrNum === 2026) return true;
        if (p.slot === 'hold') return true;
        const sellYr = Number(p.slot);
        if (sellYr > yrNum) return true;
        if (sellYr === yrNum && !p.beforeJune1) return true; // 6월 1일 이후 매도면 당해 과세
        return false;
      });

      const houseCount = heldOnJune1.length;
      // 부부 공동명의 주택은 본인 지분(50%)만 반영 (배우자 몫 제외)
      const totalPubWon = heldOnJune1.reduce((acc, p) => acc + Math.round(p.pubPrice * (p.isJoint ? 0.5 : 1)), 0);
      const anyJoint = heldOnJune1.some((p) => p.isJoint);

      if (houseCount === 0) {
        compResults.push({
          year: yr,
          houseCount: 0,
          totalPubWon: 0,
          taxBaseWon: 0,
          compTaxWon: 0,
          ruralTaxWon: 0,
          grandTotal: 0,
          rateType: '-'
        });
        return;
      }

      // 공정시장가액비율: 2026년(현행) 60% / 2027년 70% / 2028년 이후 3주택 이상 및 조정지역 내 2주택 이상 80%, 그 외 70%
      const hasRegulatedInHeld = heldOnJune1.some((p) => p.isRegulated);
      let fairMarketRatio = 0.70;
      if (yrNum === 2026) {
        fairMarketRatio = 0.60;
      } else if (yrNum >= 2028 && (houseCount >= 3 || (houseCount >= 2 && hasRegulatedInHeld))) {
        fairMarketRatio = 0.80;
      }
      const ratioPct = Math.round(fairMarketRatio * 100);

      let brackets;
      let rateLabel;
      if (yrNum === 2026) {
        brackets = houseCount >= 3 ? COMP_TAX_2027_3PLUS : COMP_TAX_2026_UNDER2;
        rateLabel = houseCount >= 3 ? '26년 현행 3주택+' : '26년 현행 2주택이하';
      } else if (yrNum === 2027) {
        brackets = houseCount >= 3 ? COMP_TAX_2027_3PLUS : COMP_TAX_2027_UNDER2;
        rateLabel = houseCount >= 3 ? '27년 3주택+' : '27년 2주택이하';
      } else {
        brackets = COMP_TAX_2028_PLUS;
        rateLabel = '28년~ 통합세율';
      }

      // 기본공제: 1세대 1주택(단독) 12억 / 그 외(다주택 및 공동명의 1주택 특례 미적용) 9억 — 본인 지분 기준
      const isSoleOneHouse = houseCount === 1 && !heldOnJune1[0].isJoint;
      const deduction = isSoleOneHouse ? 1_200_000_000 : 900_000_000;
      const taxBaseWon = Math.max(0, Math.round((totalPubWon - deduction) * fairMarketRatio));
      const grossCompTaxWon = calcProgressiveTax(taxBaseWon, brackets).tax;

      // 재산세 중복분 공제 (종부세법 시행령 제4조의2 별지 제3호서식 공식)
      // 공제액 = 부과 재산세 합계 × (종부세 과세표준 × 재산세 공정비율 60% × 0.4%) ÷ (합산 공시가격 × 60% 표준세율 재산세액)
      const propFairRatio = 0.60;
      let totalPropTax = 0;
      heldOnJune1.forEach((p) => {
        const sharePub = Math.round(p.pubPrice * (p.isJoint ? 0.5 : 1));
        const pBase = Math.round(sharePub * propFairRatio);
        totalPropTax += calcProgressiveTax(pBase, PROPERTY_TAX_BRACKETS).tax;
      });
      const numerator = Math.round(taxBaseWon * propFairRatio * 0.004);
      const denominator = calcProgressiveTax(Math.round(totalPubWon * propFairRatio), PROPERTY_TAX_BRACKETS).tax;
      let propTaxDeduction = 0;
      if (taxBaseWon > 0 && denominator > 0) {
        propTaxDeduction = Math.min(totalPropTax, Math.round(totalPropTax * (numerator / denominator)));
      }
      const compTaxWon = Math.max(0, grossCompTaxWon - propTaxDeduction);

      const dedLabel = isSoleOneHouse ? '12억 공제' : '9억 공제';
      const jointNote = anyJoint ? ' · 공동명의 50% 지분' : '';
      const rateType = `${houseCount}주택 (${dedLabel}${jointNote} · ${rateLabel} · 공정시장 ${ratioPct}%)`;

      const ruralTaxWon = Math.round(compTaxWon * 0.20); // 농어촌특별세 20%
      const grandTotal = compTaxWon + ruralTaxWon;
      totalCompAll += grandTotal;

      compResults.push({
        year: yr,
        houseCount,
        totalPubWon,
        taxBaseWon,
        compTaxWon,
        ruralTaxWon,
        grandTotal,
        rateType
      });
    });

    lastSimulation = { cgtResults, compResults, totalCgtAll, totalCompAll };
    renderResults(cgtResults, compResults, totalCgtAll, totalCompAll);
  }

  function exportResultToExcel(sim) {
    if (!sim) return;
    const rows = [];

    rows.push(['라이즈세무회계 다주택자 양도세·종부세 시뮬레이션 결과']);
    rows.push(['생성일시', new Date().toLocaleString('ko-KR')]);
    rows.push([]);

    // 1. 보유주택
    rows.push(['[1. 보유 주택 내역]', '조정지역', '명의', '취득가액(원)', '예상양도가액(원)', '공시가격(원)', '보유(년)', '거주(년)', '매도계획']);
    properties.forEach((p) => {
      rows.push([
        p.name,
        p.isRegulated ? '조정지역' : '비조정',
        p.isJoint ? '부부공동명의' : '단독명의',
        p.acqPrice,
        p.sellPrice,
        p.pubPrice,
        p.holdYears,
        p.resideYears,
        formatSlotLabel(p.slot)
      ]);
    });
    rows.push([]);

    // 2. 양도세
    rows.push(['[2. 연도별 양도소득세 예상 내역]', '매도시 보유수', '매도주택', '합산과세표준(원)', '적용세율', '양도소득세(원)', '지방소득세(원)', '총 납부예상액(원)', '금액 표기']);
    sim.cgtResults.forEach((r) => {
      const yrLabel = r.year === '2029' ? '2029년 이후' : `${r.year}년`;
      const names = r.items.length ? r.items.map((it) => it.name).join(' / ') : '매도 주택 없음';
      const rateStr = r.combinedTaxBaseWon > 0
        ? `기본 ${Math.round(r.appliedBaseRate * 100)}%` + (r.combinedSurchargeRate > 0 ? ` + 중과 ${Math.round(r.combinedSurchargeRate * 100)}%p` : '')
        : '0%';
      rows.push([
        yrLabel,
        r.items.length ? `${r.countAtSale}주택` : '-',
        names,
        r.combinedTaxBaseWon || 0,
        rateStr,
        r.totalTax,
        r.localTax,
        r.grandTotal,
        formatWon(r.grandTotal)
      ]);
    });
    rows.push(['양도소득세 합계 (지방세 포함)', '', '', '', '', '', '', sim.totalCgtAll, formatWon(sim.totalCgtAll)]);
    rows.push([]);

    // 3. 종부세
    rows.push(['[3. 연도별 종합부동산세 예상 내역 (6.1 기준)]', '보유수', '공시가격 합계(원)', '적용 구분', '과세표준(원)', '종부세(원)', '농특세(원)', '총 납부예상액(원)', '금액 표기']);
    sim.compResults.forEach((r) => {
      rows.push([
        `${r.year}년`,
        `${r.houseCount}채`,
        r.totalPubWon,
        r.rateType,
        r.taxBaseWon,
        r.compTaxWon,
        r.ruralTaxWon,
        r.grandTotal,
        formatWon(r.grandTotal)
      ]);
    });
    rows.push(['종합부동산세 합계 (농특세 포함)', '', '', '', '', '', '', sim.totalCompAll, formatWon(sim.totalCompAll)]);
    rows.push(['총 예상 세금 합계 (양도세 + 종부세)', '', '', '', '', '', '', sim.totalCgtAll + sim.totalCompAll, formatWon(sim.totalCgtAll + sim.totalCompAll)]);

    const dateStr = new Date().toISOString().slice(0, 10);

    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [
        { wch: 30 },
        { wch: 14 },
        { wch: 28 },
        { wch: 18 },
        { wch: 24 },
        { wch: 18 },
        { wch: 16 },
        { wch: 18 },
        { wch: 18 }
      ];
      // 숫자 셀에 천단위 콤마 서식 적용
      Object.keys(ws).forEach((cellRef) => {
        if (cellRef[0] === '!') return;
        const cell = ws[cellRef];
        if (cell && cell.t === 'n') {
          cell.z = '#,##0';
        }
      });
      XLSX.utils.book_append_sheet(wb, ws, '시뮬레이션 결과');
      XLSX.writeFile(wb, `라이즈_세금시뮬레이션_결과_${dateStr}.xlsx`);
      return;
    }

    // 오프라인 등으로 XLSX 라이브러리 미로드 시 CSV 폴백
    const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const csvContent = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `라이즈_세금시뮬레이션_결과_${dateStr}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderResults(cgtResults, compResults, totalCgtAll, totalCompAll) {
    const kpiEl = document.getElementById('sim-kpi');
    const cgtBody = document.getElementById('cgt-result-body');
    const compBody = document.getElementById('comp-result-body');

    if (kpiEl) {
      kpiEl.innerHTML = `
        <div class="kpi-box">
          <span>2027~2029+ 총 예상 양도소득세</span>
          <strong>${formatWon(totalCgtAll)}</strong>
          <small>지방소득세 10% 포함</small>
        </div>
        <div class="kpi-box">
          <span>2026~2029 총 예상 종합부동산세</span>
          <strong>${formatWon(totalCompAll)}</strong>
          <small>농어촌특별세 20% 포함</small>
        </div>
        <div class="kpi-box kpi-total">
          <span>시뮬레이션 총 예상 세금 합계</span>
          <strong>${formatWon(totalCgtAll + totalCompAll)}</strong>
          <small>양도세 + 종부세 합산</small>
        </div>
      `;
    }

    if (cgtBody) {
      cgtBody.innerHTML = cgtResults.map((r) => {
        if (!r.items.length) {
          return `
            <tr>
              <td><strong>${r.year === '2029' ? '2029년 이후' : r.year + '년'}</strong></td>
              <td>-</td>
              <td>매도 주택 없음</td>
              <td>-</td>
              <td>-</td>
              <td>-</td>
              <td><strong>0원</strong></td>
            </tr>
          `;
        }

        const namesHtml = r.items.map((it) => {
          const rentalBadge = it.isLongRental ? ` <span class="tag-normal">장기임대(장특 ${Math.round(it.ltRate * 100)}%)</span>` : '';
          const tag = it.isOneHouseExempt
            ? '<span class="tag-exempt">1주택 비과세(12억)</span>'
            : it.surchargeRate > 0
              ? `<span class="tag-heavy">${it.housesHeldWhenSold}주택 중과 +${Math.round(it.surchargeRate * 100)}%p</span>`
              : `<span class="tag-normal">${it.isLongRental && r.year === '2027' ? '중과배제·기본세율' : '기본세율'}</span>`;
          return `<div style="margin-bottom:4px;"><strong>${escapeHtml(it.name)}</strong> ${tag}${rentalBadge}</div>`;
        }).join('');

        const rateText = r.combinedTaxBaseWon > 0
          ? `기본 ${Math.round(r.appliedBaseRate * 100)}%` + (r.combinedSurchargeRate > 0 ? ` + 중과 ${Math.round(r.combinedSurchargeRate * 100)}%p` : '')
          : '0%';

        return `
          <tr>
            <td>
              <strong>${r.year === '2029' ? '2029년 이후' : r.year + '년'}</strong>
              ${r.note ? `<div style="font-size:11.5px; color:var(--brand); margin-top:4px;">${r.note}</div>` : ''}
            </td>
            <td>${r.countAtSale}주택 보유 상태</td>
            <td>${namesHtml}</td>
            <td>${formatWon(r.combinedTaxBaseWon)}</td>
            <td>${rateText}</td>
            <td>${formatWon(r.totalTax)}<br/><small style="color:var(--ink-muted);">(지방세 ${formatWon(r.localTax)})</small></td>
            <td><strong style="color:var(--brand); font-size:16px;">${formatWon(r.grandTotal)}</strong></td>
          </tr>
        `;
      }).join('');
    }

    if (compBody) {
      compBody.innerHTML = compResults.map((r) => `
        <tr>
          <td><strong>${r.year === '2026' ? '2026년 (현행)' : `${r.year}년 (6.1 기준)`}</strong></td>
          <td>${r.houseCount}채</td>
          <td>${formatWon(r.totalPubWon)}</td>
          <td>${r.rateType}</td>
          <td>${formatWon(r.taxBaseWon)}</td>
          <td>${formatWon(r.compTaxWon)}<br/><small style="color:var(--ink-muted);">(농특세 ${formatWon(r.ruralTaxWon)})</small></td>
          <td><strong style="color:var(--brand); font-size:16px;">${formatWon(r.grandTotal)}</strong></td>
        </tr>
      `).join('');
    }
  }

  function formatManwon(manwon) {
    const n = Math.round(Number(manwon) || 0);
    if (n === 0) return '0원';
    const eok = Math.floor(n / 10000);
    const man = n % 10000;
    if (eok > 0 && man > 0) return `${eok.toLocaleString()}억 ${man.toLocaleString()}만원`;
    if (eok > 0) return `${eok.toLocaleString()}억원`;
    return `${man.toLocaleString()}만원`;
  }

  function formatWon(won) {
    const manwon = Math.round(won / 10_000);
    return formatManwon(manwon);
  }

  function formatSlotLabel(slot) {
    if (slot === 'hold') return '보유 유지';
    if (slot === '2029') return '2029년 이후';
    return `${slot}년 매도`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
})();
