'use strict';
// A stop name used once, at a place the route passes twice, goes where the GPX list puts it.
const assert = require('assert');
const { orderStops } = require('../js/stops-order.js');

// Out along a road to a far point, then back along the same road
const line = [[0, 0], [0, 0.002], [0.002, 0.004], [0, 0.002], [0, 0]];
const stops = [
  { name: 'Start', lat: 0, lon: 0 },
  { name: 'Middle', lat: 0, lon: 0.001 },      // both passes go through here
  { name: 'Far', lat: 0.002, lon: 0.004 },
  { name: 'Last', lat: 0, lon: 0.001 }           // listed after Far: second pass
];
const names = orderStops([line], stops).map(s => s.name);
assert.deepStrictEqual(names, ['Start', 'Middle', 'Far', 'Last']);
console.log('PASS stop at a twice-passed place follows the list order');
