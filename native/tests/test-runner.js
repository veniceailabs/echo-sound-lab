#!/usr/bin/env node

/**
 * Echo Sound Lab Core - Test Runner
 * Tests the Node.js native addon
 */

const path = require('path');

console.log('🧪 Echo Sound Lab Core Test Suite\n');

// Test 1: Load native addon
console.log('Test 1: Load native addon...');
try {
  const binding = require(path.join(__dirname, '../build/Release/echo-sound-lab.node'));
  console.log('✅ Native addon loaded successfully');
} catch (err) {
  console.error('❌ Failed to load native addon:');
  console.error(err.message);
  process.exit(1);
}

// Test 2: Create MasteringEngine instance
console.log('\nTest 2: Create MasteringEngine instance...');
try {
  const { MasteringEngine } = binding;
  const engine = new MasteringEngine(48000);
  console.log('✅ MasteringEngine instance created');
} catch (err) {
  console.error('❌ Failed to create instance:', err.message);
  process.exit(1);
}

// Test 3: Process audio
console.log('\nTest 3: Process audio block...');
try {
  const { MasteringEngine } = binding;
  const engine = new MasteringEngine(48000);

  // Create test audio (1 second of silence)
  const audioBuffer = new Float32Array(48000);

  // Process
  const output = engine.process(audioBuffer, 1);

  if (output instanceof Float32Array && output.length === 48000) {
    console.log('✅ Audio processing successful');
  } else {
    throw new Error('Output is not correct type/length');
  }
} catch (err) {
  console.error('❌ Audio processing failed:', err.message);
  process.exit(1);
}

// Test 4: Set LUFS target
console.log('\nTest 4: Set LUFS target...');
try {
  const { MasteringEngine } = binding;
  const engine = new MasteringEngine(48000);
  engine.setLUFSTarget(-14);
  console.log('✅ LUFS target set to -14');
} catch (err) {
  console.error('❌ Failed to set LUFS target:', err.message);
  process.exit(1);
}

// Test 5: Set saturation
console.log('\nTest 5: Configure saturation...');
try {
  const { MasteringEngine } = binding;
  const engine = new MasteringEngine(48000);
  engine.setSaturation(0.5, 1.5);
  console.log('✅ Saturation configured');
} catch (err) {
  console.error('❌ Failed to configure saturation:', err.message);
  process.exit(1);
}

// Test 6: Get metrics
console.log('\nTest 6: Get loudness metrics...');
try {
  const { MasteringEngine } = binding;
  const engine = new MasteringEngine(48000);

  // Process some audio first
  const audioBuffer = new Float32Array(48000).fill(0.1);  // Test signal
  engine.process(audioBuffer, 1);

  const metrics = engine.getMetrics();

  if (metrics && typeof metrics === 'object') {
    console.log('✅ Metrics retrieved:');
    console.log(`   - Integrated LUFS: ${metrics.integrated_lufs?.toFixed(2) || 'N/A'}`);
    console.log(`   - True Peak: ${metrics.true_peak_dbfs?.toFixed(2) || 'N/A'} dBFS`);
    console.log(`   - Loudness Range: ${metrics.loudness_range?.toFixed(2) || 'N/A'} LU`);
  } else {
    throw new Error('Metrics object is invalid');
  }
} catch (err) {
  console.error('❌ Failed to get metrics:', err.message);
  process.exit(1);
}

// Test 7: Reset engine
console.log('\nTest 7: Reset engine state...');
try {
  const { MasteringEngine } = binding;
  const engine = new MasteringEngine(48000);
  engine.reset();
  console.log('✅ Engine reset successfully');
} catch (err) {
  console.error('❌ Failed to reset engine:', err.message);
  process.exit(1);
}

console.log('\n✅ All tests passed!\n');
console.log('📊 Test Summary:');
console.log('   - Native addon loading: ✅');
console.log('   - Instance creation: ✅');
console.log('   - Audio processing: ✅');
console.log('   - LUFS targeting: ✅');
console.log('   - Saturation config: ✅');
console.log('   - Metrics retrieval: ✅');
console.log('   - State management: ✅');
console.log('\n🎉 Phase 1 Week 4 verification complete!\n');
