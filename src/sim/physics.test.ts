import test from 'node:test';
import assert from 'node:assert/strict';
import {
  triggerPiezoPlate,
  stepPiezoPlates,
  computeLedLuminance,
  traceLaserWaypoints,
  computeLdrTelemetry,
  type PiezoPlateState,
} from './physics';

test('piezoelectric plate trigger produces realistic voltage and mJ energy', () => {
  const plate: PiezoPlateState = { id: 1, energy: 0, voltage: 0 };
  const { updated, energyHarvestedMj } = triggerPiezoPlate(plate, 1.0);
  assert.equal(updated.energy, 1.0);
  assert.equal(updated.voltage, 8.4);
  assert.ok(energyHarvestedMj > 1.4 && energyHarvestedMj < 1.6);
});

test('piezoelectric plates decay exponentially to zero over time', () => {
  let plates: PiezoPlateState[] = [{ id: 1, energy: 1.0, voltage: 8.4 }];
  plates = stepPiezoPlates(plates, 0.5);
  assert.ok(plates[0].energy < 0.4 && plates[0].energy > 0.2);
  plates = stepPiezoPlates(plates, 3.0);
  assert.equal(plates[0].energy, 0);
  assert.equal(plates[0].voltage, 0);
});

test('LED chamber luminance rises smoothly with consecutive active plates', () => {
  const idle = computeLedLuminance([{ id: 1, energy: 0, voltage: 0 }]);
  const one = computeLedLuminance([{ id: 1, energy: 1, voltage: 8.4 }]);
  const four = computeLedLuminance([
    { id: 1, energy: 1, voltage: 8.4 },
    { id: 2, energy: 1, voltage: 8.4 },
    { id: 3, energy: 1, voltage: 8.4 },
    { id: 4, energy: 1, voltage: 8.4 },
  ]);
  assert.equal(idle, 0);
  assert.ok(one > 0.3 && one < 0.4);
  assert.ok(four > one && four <= 1);
});

test('laser beam reaches LDR when corridor is unobstructed', () => {
  const path = [
    { x: 0, y: 50 },
    { x: 100, y: 10 },
    { x: 200, y: 90 },
  ];
  const trace = traceLaserWaypoints(path, { center: { x: 100, y: 80 }, radius: 12 });
  assert.equal(trace.hitLdr, true);
  assert.equal(trace.hitPoint, null);
  assert.equal(trace.segments.length, 2);
});

test('laser beam terminates accurately when intercepted by silhouette', () => {
  const path = [
    { x: 0, y: 50 },
    { x: 100, y: 50 },
    { x: 200, y: 90 },
  ];
  const trace = traceLaserWaypoints(path, { center: { x: 50, y: 50 }, radius: 10 });
  assert.equal(trace.hitLdr, false);
  assert.ok(trace.hitPoint !== null);
  assert.ok(Math.abs(trace.hitPoint.x - 40) < 0.01);
  assert.equal(trace.segments.length, 1);
  assert.equal(trace.segments[0].blocked, true);
});

test('LDR telemetry flips to breach when any laser beam is obstructed', () => {
  const clear = computeLdrTelemetry(2, 2);
  assert.equal(clear.breached, false);
  assert.equal(clear.lux, 980);

  const partial = computeLdrTelemetry(1, 2);
  assert.equal(partial.breached, true);
  assert.ok(partial.lux < 600);

  const fullBlock = computeLdrTelemetry(0, 2);
  assert.equal(fullBlock.breached, true);
  assert.equal(fullBlock.lux, 42);
  assert.ok(fullBlock.adc < 120);
});
