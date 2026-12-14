#!/usr/bin/env node
'use strict';
// bin/feedback.js - geri besleme: yayinlarin gercek izlenmelerini analiz et
const { runFeedback } = require('../src/feedback');

(async () => {
  try {
    const ins = await runFeedback();
    console.log(JSON.stringify(ins, null, 2));
    process.exit(0);
  } catch (e) {
    console.error('FEEDBACK HATA:', e);
    process.exit(1);
  }
})();
