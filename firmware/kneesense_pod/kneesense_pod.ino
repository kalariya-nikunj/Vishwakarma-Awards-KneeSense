/*
 * KneeSense sensor-pod firmware  --  packet layout v1
 * ===================================================
 * Board : Seeed Studio XIAO nRF52840 Sense  (onboard LSM6DS3TR-C IMU)
 * Core  : Adafruit nRF52  (Bluefruit BLE stack)
 * Spec  : HANDOFF/04_software/DATA_FORMAT.md section 3 (final v1 contract)
 * Decoder it must match : HANDOFF/01_hardware/firmware/kneesense_ble_adapter.py
 *
 * One firmware, two boards. Choose the role below and flash each board once:
 *     POD_ROLE == ROLE_THIGH  -> advertises "KS-THIGH", device_id 1, motion only
 *     POD_ROLE == ROLE_SHANK  -> advertises "KS-SHANK", device_id 2, motion + 4 FSR
 *
 * The pod samples continuously at 100 Hz from power-on. `seq` counts every
 * sample since power-on. Samples are queued only while a BLE client has
 * notifications enabled; subscribing starts the stream, disconnecting ends it.
 * There is no start/stop command.
 *
 * Build switches (top of file):
 *   OUTPUT_BLE    1 = stream over BLE (normal)       0 = USB-serial JSON bench mode
 *   TEST_PATTERN  1 = emit the adapter's test pattern instead of real sensors
 */

/* ----------------------------------------------------------------------- *
 *  Build configuration
 * ----------------------------------------------------------------------- */
#define ROLE_THIGH 1
#define ROLE_SHANK 2

// These may be overridden with a -D build flag; the defaults are the normal build.
#ifndef POD_ROLE
  #define POD_ROLE   ROLE_SHANK    // <-- set per board before flashing
#endif
#ifndef OUTPUT_BLE
  #define OUTPUT_BLE    1          // 1 = BLE, 0 = USB-serial JSON bench fallback
#endif
#ifndef TEST_PATTERN
  #define TEST_PATTERN  0          // 1 = synthetic pattern (check_adapter.py), 0 = sensors
#endif

/* ----------------------------------------------------------------------- *
 *  Derived role constants
 * ----------------------------------------------------------------------- */
#if POD_ROLE == ROLE_SHANK
  #define DEVICE_NAME   "KS-SHANK"
  #define DEVICE_ID     2
  #define HAS_FSR       1
  #define RECORD_SIZE   24          // <I6h4H
#elif POD_ROLE == ROLE_THIGH
  #define DEVICE_NAME   "KS-THIGH"
  #define DEVICE_ID     1
  #define HAS_FSR       0
  #define RECORD_SIZE   16          // <I6h
#else
  #error "Set POD_ROLE to ROLE_THIGH or ROLE_SHANK"
#endif

#define PACKET_VERSION  1
#define HEADER_SIZE     8
#define MAX_SAMPLES     8           // decoder accepts 1..8 per packet
#define SAMPLE_PERIOD_US 10000UL    // 100 Hz
#define LATE_THRESH_US  15000UL     // a tick gap wider than this -> LATE

// Header flag bits (DATA_FORMAT.md section 3)
#define FLAG_HAS_FSR    0x01
#define FLAG_LATE       0x02
#define FLAG_IMU_ERROR  0x04
#define FLAG_OVERFLOW   0x08

/* ----------------------------------------------------------------------- *
 *  Includes
 * ----------------------------------------------------------------------- */
#if OUTPUT_BLE
  #include <bluefruit.h>
#endif
#include <Wire.h>
#include "LSM6DS3.h"               // Seeed Arduino LSM6DS3

// LSM6DS3(TR-C) output registers (gyro then accel, 2 bytes each, little-endian)
#define LSM6DS3_OUTX_L_G   0x22    // gx, gy, gz at 0x22/0x24/0x26
#define LSM6DS3_OUTX_L_XL  0x28    // ax, ay, az at 0x28/0x2A/0x2C

/* ----------------------------------------------------------------------- *
 *  BLE 128-bit UUIDs, little-endian byte order (Bluefruit wants LSB-first)
 *    service        831692ae-13d6-4d1d-b4a0-5f63f3dc99c1
 *    data (notify)  9c0c8873-4ac1-447e-930a-798d99c4b733
 * ----------------------------------------------------------------------- */
#if OUTPUT_BLE
static const uint8_t UUID_SERVICE[16] = {
  0xc1,0x99,0xdc,0xf3,0x63,0x5f,0xa0,0xb4,0x1d,0x4d,0xd6,0x13,0xae,0x92,0x16,0x83 };
static const uint8_t UUID_DATA[16] = {
  0x33,0xb7,0xc4,0x99,0x8d,0x79,0x0a,0x93,0x7e,0x44,0xc1,0x4a,0x73,0x88,0x0c,0x9c };

BLEService        podService(UUID_SERVICE);
BLECharacteristic bleData(UUID_DATA);

static volatile uint16_t g_connHandle = BLE_CONN_HANDLE_INVALID;
static volatile uint16_t g_mtu        = BLE_GATT_ATT_MTU_DEFAULT;   // 23 until exchanged
#endif

/* ----------------------------------------------------------------------- *
 *  Sensor driver
 * ----------------------------------------------------------------------- */
LSM6DS3 imu(I2C_MODE, 0x6A);        // XIAO nRF52840 Sense onboard IMU
static bool g_imuReady = false;

#if HAS_FSR
static const uint8_t FSR_PINS[4] = { A0, A1, A2, A3 };  // heel, mt1, mt5, toe
#endif

/* ----------------------------------------------------------------------- *
 *  SPSC ring buffer   (producer = 100 Hz timer, consumer = loop)
 *    - head written only by producer, tail only by consumer -> lock-free
 * ----------------------------------------------------------------------- */
struct Sample {
  uint32_t seq;
  uint32_t t_us;        // micros() at the start of the read cycle (32-bit)
  int16_t  motion[6];   // ax ay az gx gy gz
#if HAS_FSR
  uint16_t fsr[4];      // heel mt1 mt5 toe, 0..4095
#endif
  bool     late;        // first sample after a missed 10 ms tick
  bool     imuError;    // IMU read failed -> motion repeats previous sample
  bool     ovfBefore;   // a sample was dropped just before this one (seq gap)
};

#define RING_LEN 64
static volatile Sample   g_ring[RING_LEN];
static volatile uint16_t g_head = 0;      // producer writes here next
static volatile uint16_t g_tail = 0;      // consumer reads here next

static volatile uint32_t g_seq            = 0;      // next seq to assign
static volatile bool     g_streaming      = false;  // client subscribed?
static volatile bool     g_overflowPending = false; // a drop awaiting its flag
static int16_t           g_lastMotion[6]  = {0,0,0,0,0,0};
static uint32_t          g_lastSampleUs   = 0;
static bool              g_haveLastSample = false;

static inline uint16_t ringNext(uint16_t i) { return (uint16_t)((i + 1) % RING_LEN); }
static inline bool     ringEmpty()          { return g_head == g_tail; }
static inline bool     ringFull()           { return ringNext(g_head) == g_tail; }

/* ----------------------------------------------------------------------- *
 *  100 Hz sampling timer (Adafruit SoftwareTimer -> FreeRTOS context,
 *  so blocking I2C reads are allowed here)
 * ----------------------------------------------------------------------- */
SoftwareTimer sampleTimer;

static void readMotion(int16_t out[6], bool &err, uint32_t seq) {
#if TEST_PATTERN
  // Exact values from kneesense_ble_adapter.test_pattern(device, seq).
  uint32_t s = seq;
  out[0] = (int16_t)(s & 0x7FFF);        // ax
  out[1] = (int16_t)(-(int32_t)(s & 0x7FFF)); // ay
  out[2] = 1000;                         // az
  out[3] = (int16_t)(s % 360);           // gx
  out[4] = (int16_t)(-(int32_t)(s % 360)); // gy
  out[5] = 0;                            // gz
  err = false;
  return;
#else
  if (!g_imuReady) { for (int i = 0; i < 6; i++) out[i] = 0; err = true; return; }
  int16_t ax, ay, az, gx, gy, gz;
  int st = 0;   // OR of status_t results (IMU_SUCCESS == 0)
  st |= imu.readRegisterInt16(&gx, LSM6DS3_OUTX_L_G);
  st |= imu.readRegisterInt16(&gy, LSM6DS3_OUTX_L_G + 2);
  st |= imu.readRegisterInt16(&gz, LSM6DS3_OUTX_L_G + 4);
  st |= imu.readRegisterInt16(&ax, LSM6DS3_OUTX_L_XL);
  st |= imu.readRegisterInt16(&ay, LSM6DS3_OUTX_L_XL + 2);
  st |= imu.readRegisterInt16(&az, LSM6DS3_OUTX_L_XL + 4);
  if (st != 0) { err = true; return; }   // leave out[] untouched -> caller repeats
  out[0] = ax; out[1] = ay; out[2] = az;
  out[3] = gx; out[4] = gy; out[5] = gz;
  err = false;
#endif
}

#if HAS_FSR
static void readFsr(uint16_t out[4], uint32_t seq) {
#if TEST_PATTERN
  uint32_t s = seq;
  out[0] = (uint16_t)(s % 4096);
  out[1] = (uint16_t)((s + 1024) % 4096);
  out[2] = (uint16_t)((s + 2048) % 4096);
  out[3] = (uint16_t)((s + 3072) % 4096);
#else
  for (int i = 0; i < 4; i++) {
    int v = analogRead(FSR_PINS[i]);     // 12-bit: 0..4095
    if (v < 0) v = 0; if (v > 4095) v = 4095;
    out[i] = (uint16_t)v;
  }
#endif
}
#endif

static void sampleTick(TimerHandle_t) {
  uint32_t now = micros();
  uint32_t seq = g_seq;                  // seq for this sample
  g_seq = seq + 1;                       // every taken sample consumes a seq

  // LATE: wider-than-expected gap since the previous sample (time gap, no seq gap)
  bool late = g_haveLastSample && ((uint32_t)(now - g_lastSampleUs) > LATE_THRESH_US);
  g_lastSampleUs = now;
  g_haveLastSample = true;

  // Read sensors. Start from the previous motion values so that an IMU read
  // error leaves the sample repeating the last good reading (per the spec).
  int16_t motion[6];
  bool imuErr = false;
  for (int i = 0; i < 6; i++) motion[i] = g_lastMotion[i];
  readMotion(motion, imuErr, seq);
  for (int i = 0; i < 6; i++) g_lastMotion[i] = motion[i];
#if HAS_FSR
  uint16_t fsr[4];
  readFsr(fsr, seq);
#endif

  if (!g_streaming) return;              // seq still advanced; nothing queued

  if (ringFull()) {                      // send buffer full -> drop, flag the next one
    g_overflowPending = true;
    return;                              // this seq is lost -> decoder sees a gap
  }

  volatile Sample &slot = g_ring[g_head];
  slot.seq = seq;
  slot.t_us = now;
  for (int i = 0; i < 6; i++) slot.motion[i] = motion[i];
#if HAS_FSR
  for (int i = 0; i < 4; i++) slot.fsr[i] = fsr[i];
#endif
  slot.late = late;
  slot.imuError = imuErr;
  slot.ovfBefore = g_overflowPending;
  g_overflowPending = false;
  g_head = ringNext(g_head);
}

/* ----------------------------------------------------------------------- *
 *  Packet building + little-endian helpers
 * ----------------------------------------------------------------------- */
static inline void put_u16(uint8_t *p, uint16_t v) { p[0]=v; p[1]=v>>8; }
static inline void put_u32(uint8_t *p, uint32_t v) { p[0]=v; p[1]=v>>8; p[2]=v>>16; p[3]=v>>24; }

#if OUTPUT_BLE
static uint16_t batchN() {
  int payload = (int)g_mtu - 3 - HEADER_SIZE;   // ATT notify overhead = 3
  if (payload < RECORD_SIZE) return 1;          // decoder still accepts n=1
  int n = payload / RECORD_SIZE;
  if (n > MAX_SAMPLES) n = MAX_SAMPLES;
  return (uint16_t)n;
}

// Build one v1 packet from up to `limit` consecutive ring samples starting at
// `start`. Never spans a seq gap (stops before the next ovfBefore sample).
// Returns packet length; sets *consumed to the number of samples packed.
static uint16_t buildPacket(uint16_t start, uint16_t limit,
                            uint8_t *buf, uint16_t *consumed) {
  uint16_t i = start;
  uint16_t count = 0;
  uint8_t  flags = HAS_FSR ? FLAG_HAS_FSR : 0;
  uint32_t seq0  = g_ring[i].seq;
  uint8_t *w = buf + HEADER_SIZE;

  while (count < limit && i != g_head) {
    volatile Sample &s = g_ring[i];
    if (count > 0 && s.ovfBefore) break;        // seq gap -> new packet
    if (count == 0 && s.ovfBefore) flags |= FLAG_OVERFLOW;
    if (s.late)     flags |= FLAG_LATE;
    if (s.imuError) flags |= FLAG_IMU_ERROR;

    put_u32(w, s.t_us); w += 4;
    for (int k = 0; k < 6; k++) { put_u16(w, (uint16_t)s.motion[k]); w += 2; }
#if HAS_FSR
    for (int k = 0; k < 4; k++) { put_u16(w, s.fsr[k]); w += 2; }
#endif
    count++;
    i = ringNext(i);
  }

  buf[0] = PACKET_VERSION;
  buf[1] = DEVICE_ID;
  buf[2] = (uint8_t)count;
  buf[3] = flags;
  put_u32(buf + 4, seq0);
  *consumed = count;
  return (uint16_t)(HEADER_SIZE + count * RECORD_SIZE);
}
#endif // OUTPUT_BLE

/* ----------------------------------------------------------------------- *
 *  BLE callbacks
 * ----------------------------------------------------------------------- */
#if OUTPUT_BLE
static void resetStreamState() {
  g_tail = g_head;                  // discard anything queued
  g_overflowPending = false;
}

void onConnect(uint16_t conn_handle) {
  g_connHandle = conn_handle;
  BLEConnection *conn = Bluefruit.Connection(conn_handle);
  if (conn) {
    conn->requestMtuExchange(247);
    conn->requestConnectionParameter(8);   // 10 ms interval for throughput
    g_mtu = conn->getMtu();
  }
}

void onDisconnect(uint16_t, uint8_t) {
  g_connHandle = BLE_CONN_HANDLE_INVALID;
  g_mtu = BLE_GATT_ATT_MTU_DEFAULT;
  g_streaming = false;
  resetStreamState();
}

void onCccdWrite(uint16_t, BLECharacteristic *chr, uint16_t value) {
  if (chr->uuid == bleData.uuid) {
    bool enabled = (value & 0x0001);        // notifications on?
    if (enabled && !g_streaming) {
      resetStreamState();                   // clean start; seq keeps running
      g_mtu = Bluefruit.Connection(g_connHandle)->getMtu();
    }
    g_streaming = enabled;
  }
}
#endif

/* ----------------------------------------------------------------------- *
 *  USB-serial bench mode (OUTPUT_BLE 0): one JSON object per line, LF end.
 *  t_dev_us is unwrapped to 64-bit here.
 * ----------------------------------------------------------------------- */
#if !OUTPUT_BLE
static uint64_t g_time64 = 0;
static uint32_t g_prev32 = 0;
static bool     g_haveTime = false;

static void printU64(uint64_t v) {       // Print lacks a portable uint64_t overload
  char tmp[21];
  uint8_t n = 0;
  if (v == 0) { Serial.print('0'); return; }
  while (v > 0) { tmp[n++] = (char)('0' + (uint8_t)(v % 10)); v /= 10; }
  while (n > 0) Serial.print(tmp[--n]);
}

static void printSampleJson(volatile Sample &s) {
  if (!g_haveTime) { g_time64 = s.t_us; g_prev32 = s.t_us; g_haveTime = true; }
  else {
    if (s.t_us < g_prev32) g_time64 += (uint64_t)1 << 32;     // wrap
    g_time64 = (g_time64 & ~((uint64_t)0xFFFFFFFF)) | s.t_us;
    g_prev32 = s.t_us;
  }
  Serial.print("{\"seq\":");      Serial.print(s.seq);
  Serial.print(",\"t_dev_us\":"); printU64(g_time64);
  const char *mk[6] = {"ax","ay","az","gx","gy","gz"};
  for (int i = 0; i < 6; i++) { Serial.print(",\""); Serial.print(mk[i]);
                                Serial.print("\":"); Serial.print(s.motion[i]); }
#if HAS_FSR
  const char *fk[4] = {"fsr_heel","fsr_mt1","fsr_mt5","fsr_toe"};
  for (int i = 0; i < 4; i++) { Serial.print(",\""); Serial.print(fk[i]);
                                Serial.print("\":"); Serial.print(s.fsr[i]); }
#endif
  Serial.println("}");
}
#endif

/* ----------------------------------------------------------------------- *
 *  Setup
 * ----------------------------------------------------------------------- */
static void setupSensors() {
  Wire.begin();
  imu.settings.accelRange      = 8;       // +/- 8 g
  imu.settings.gyroRange       = 2000;    // +/- 2000 dps
  imu.settings.accelSampleRate = 104;     // nearest ODR >= 100 Hz
  imu.settings.gyroSampleRate  = 104;
  imu.settings.accelBandWidth  = 50;
  g_imuReady = (imu.begin() == 0);
#if HAS_FSR
  analogReadResolution(12);               // 0..4095
  for (int i = 0; i < 4; i++) pinMode(FSR_PINS[i], INPUT);
#endif
}

void setup() {
  Serial.begin(115200);                   // USB CDC ignores the rate

  setupSensors();

#if OUTPUT_BLE
  Bluefruit.begin();
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);   // MTU up to 247, bigger queues
  Bluefruit.setTxPower(4);
  Bluefruit.setName(DEVICE_NAME);
  Bluefruit.Periph.setConnectCallback(onConnect);
  Bluefruit.Periph.setDisconnectCallback(onDisconnect);

  podService.begin();
  bleData.setProperties(CHR_PROPS_NOTIFY);
  bleData.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  bleData.setMaxLen(HEADER_SIZE + MAX_SAMPLES * RECORD_SIZE);  // up to 200 bytes
  bleData.setCccdWriteCallback(onCccdWrite);
  bleData.begin();

  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addTxPower();
  Bluefruit.Advertising.addService(podService);
  Bluefruit.ScanResponse.addName();
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(32, 244);
  Bluefruit.Advertising.setFastTimeout(30);
  Bluefruit.Advertising.start(0);
#else
  g_streaming = true;                     // serial mode streams from boot
#endif

  // Start the 100 Hz sampler (continuous from power-on; seq counts from here).
  sampleTimer.begin(10 /* ms */, sampleTick);
  sampleTimer.start();
}

/* ----------------------------------------------------------------------- *
 *  Main loop  --  drain the ring and transmit
 * ----------------------------------------------------------------------- */
void loop() {
#if OUTPUT_BLE
  if (g_streaming && g_connHandle != BLE_CONN_HANDLE_INVALID && !ringEmpty()) {
    static uint8_t packet[HEADER_SIZE + MAX_SAMPLES * RECORD_SIZE];
    uint16_t consumed = 0;
    uint16_t len = buildPacket(g_tail, batchN(), packet, &consumed);
    if (consumed > 0) {
      if (bleData.notify(packet, len)) {
        for (uint16_t k = 0; k < consumed; k++) g_tail = ringNext(g_tail);
      } else {
        delay(2);   // stack busy / not ready; keep samples queued, retry
      }
    }
  } else {
    delay(1);
  }
#else
  while (!ringEmpty()) {
    printSampleJson(g_ring[g_tail]);
    g_tail = ringNext(g_tail);
  }
  delay(1);
#endif
}
