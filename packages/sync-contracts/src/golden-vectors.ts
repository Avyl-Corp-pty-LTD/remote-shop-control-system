export const semanticHashGoldenVectors = [
  {
    name: 'nested strings, controls, unicode, safe integers, arrays and null',
    input: {
      operationType: 'system.probe',
      payloadVersion: 1,
      shopId: '00000000-0000-4000-8000-000000000001',
      shopSessionId: '52000000-0000-4000-8000-000000000001',
      deviceId: '54000000-0000-4000-8000-000000000001',
      localSequence: 7,
      dependencyIds: [
        '56000000-0000-4000-8000-00000000000B',
        '56000000-0000-4000-8000-00000000000a',
      ],
      payload: {
        z: 'quote" slash\\ newline\n control\u0001 DEL\u007f separator\u2028 astral 😀 Café',
        A: null,
        numbers: [-0, -17, [{ b: true, a: 'nested' }]],
      },
    },
    canonicalText:
      String.raw`{"dependencyIds":["56000000-0000-4000-8000-00000000000a","56000000-0000-4000-8000-00000000000b"],"deviceId":"54000000-0000-4000-8000-000000000001","hashVersion":1,"localSequence":7,"operationType":"system.probe","payload":{"A":null,"numbers":[0,-17,[{"a":"nested","b":true}]],"z":"quote\" slash\\ newline\n control\u0001 DEL__DEL__ separator__SEP__ astral 😀 Café"},"payloadVersion":1,"sessionId":"52000000-0000-4000-8000-000000000001","shopId":"00000000-0000-4000-8000-000000000001"}`
        .replace('__DEL__', String.fromCharCode(127))
        .replace('__SEP__', String.fromCharCode(8232)),
    sha256: 'b128d40b3aee6dd70e56f75ff7adb815bb264c595b096e12283b18d983fa6b48',
  },
  {
    name: 'semantic payload change',
    input: {
      operationType: 'system.probe',
      payloadVersion: 1,
      shopId: '00000000-0000-4000-8000-000000000001',
      shopSessionId: '52000000-0000-4000-8000-000000000001',
      deviceId: '54000000-0000-4000-8000-000000000001',
      localSequence: 7,
      dependencyIds: [
        '56000000-0000-4000-8000-00000000000B',
        '56000000-0000-4000-8000-00000000000a',
      ],
      payload: {
        z: 'quote" slash\\ newline\n control\u0001 DEL\u007f separator\u2028 astral 😀 Café',
        A: null,
        numbers: [-0, -17, [{ b: true, a: 'changed' }]],
      },
    },
    canonicalText:
      String.raw`{"dependencyIds":["56000000-0000-4000-8000-00000000000a","56000000-0000-4000-8000-00000000000b"],"deviceId":"54000000-0000-4000-8000-000000000001","hashVersion":1,"localSequence":7,"operationType":"system.probe","payload":{"A":null,"numbers":[0,-17,[{"a":"changed","b":true}]],"z":"quote\" slash\\ newline\n control\u0001 DEL__DEL__ separator__SEP__ astral 😀 Café"},"payloadVersion":1,"sessionId":"52000000-0000-4000-8000-000000000001","shopId":"00000000-0000-4000-8000-000000000001"}`
        .replace('__DEL__', String.fromCharCode(127))
        .replace('__SEP__', String.fromCharCode(8232)),
    sha256: 'e35cd43a8abc4b6f3696290a30637a4a18e0bc4543a50e93bf4ef60e3b983013',
  },
] as const;
