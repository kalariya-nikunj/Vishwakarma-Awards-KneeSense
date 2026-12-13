// KneeSense v1.2. Original XIAO nRF52840 Sense, Seeed nRF52 Boards 1.1.13.
// Build with compiler.cpp.extra_flags=-DKNEESENSE_POD_ID=1 (thigh) or =2 (shank).
// Derived from the real-sensor shank v1.1 release; both roles use BLE wire format v1.
// USB CDC emits one decoded sample per JSON line. BLE uses the existing v1 decoder.
#include <Arduino.h>
#include <Adafruit_TinyUSB.h>
#include <bluefruit.h>
#include <Wire.h>
#include <LSM6DS3.h>

#if !defined(TARGET_SEEED_XIAO_NRF52840_SENSE) || !defined(NRF52840_XXAA)
#error "Select Seeed XIAO nRF52840 Sense in the non-mbed Seeed nRF52 Boards package."
#endif

#if KNEESENSE_POD_ID == 1
const char podName[] = "KS-THIGH";
const uint8_t roleFlags = 0;
#elif KNEESENSE_POD_ID == 2
const char podName[] = "KS-SHANK";
const uint8_t roleFlags = 0x01;  // HAS_FSR
const uint8_t fsrPins[] = {A0, A1, A2, A3};  // Heel, MT1, MT5, hallux (J1 pins 2–5).
#else
#error "Set KNEESENSE_POD_ID to 1 (thigh) or 2 (shank) at build time."
#endif
const uint32_t periodUs = 10000;
const uint8_t imuAddress = 0x6A;
const uint8_t lateTick = 0x02, imuError = 0x04, overflow = 0x08;
const uint8_t headerBytes = 8, maxBatch = 8, queueCapacity = 64;
// Bluefruit expects these 128-bit UUIDs least-significant byte first.
const uint8_t serviceUuid[16] = {0xC1,0x99,0xDC,0xF3,0x63,0x5F,0xA0,0xB4,0x1D,0x4D,0xD6,0x13,0xAE,0x92,0x16,0x83};
const uint8_t notifyUuid[16] = {0x33,0xB7,0xC4,0x99,0x8D,0x79,0x0A,0x93,0x7E,0x44,0xC1,0x4A,0x73,0x88,0x0C,0x9C};

struct Sample {
  uint32_t timeUs;
  int16_t motion[6];  // ax ay az gx gy gz, native sensor axes, signed raw counts
#if KNEESENSE_POD_ID == 2
  uint16_t fsr[4];    // unsigned 12-bit ADC counts
#endif
};
static_assert(sizeof(Sample) == (KNEESENSE_POD_ID == 1 ? 16 : 24), "BLE v1 record size");

LSM6DS3 imu(I2C_MODE, imuAddress);
BLEService service(serviceUuid);
BLECharacteristic dataChar(notifyUuid);
bool imuReady = false, radioReady = false;
int16_t lastGoodMotion[6] = {};
uint32_t nextTick, nextSeq = 0, previousUs = 0, wraps = 0;

// Only the sampling loop owns the queue. Samples queued for a subscription
// have consecutive sequence numbers; every acquired sample advances nextSeq.
Sample samples[queueCapacity];
uint8_t head = 0, queued = 0, pendingFlags = 0;
uint32_t firstSeq = 0;
volatile uint32_t linkGeneration = 0;
uint32_t queueGeneration = 0;

bool readImuBytes(uint8_t reg, uint8_t *data, uint8_t length) {
  Wire1.beginTransmission(imuAddress);
  Wire1.write(reg);
  if (Wire1.endTransmission(false) != 0 || Wire1.requestFrom(imuAddress, length) != length) return false;
  for (uint8_t i = 0; i < length; ++i) data[i] = Wire1.read();
  return true;
}

bool configureImu() {
  imu.settings.accelRange = 8;
  imu.settings.gyroRange = 2000;
  imu.settings.accelSampleRate = 416;
  imu.settings.gyroSampleRate = 416;
  imu.settings.accelBandWidth = 100;
  if (imu.begin() != IMU_SUCCESS) return false;  // The Sense library powers the IMU and starts Wire1.
  uint8_t ctrl3;
  if (!readImuBytes(LSM6DS3_ACC_GYRO_CTRL3_C, &ctrl3, 1)) return false;
  // Latch each output word until both bytes have been read. Increment the register on burst reads.
  if (imu.writeRegister(LSM6DS3_ACC_GYRO_CTRL3_C, ctrl3 | 0x44) != IMU_SUCCESS) return false;
  uint8_t controls[3];
  if (!readImuBytes(LSM6DS3_ACC_GYRO_CTRL1_XL, controls, sizeof(controls))) return false;
  return (controls[0] & 0xFC) == 0x6C && (controls[1] & 0xFE) == 0x6C && (controls[2] & 0x44) == 0x44;
}

bool readMotion(int16_t *motion) {
  uint8_t raw[12];
  if (!readImuBytes(LSM6DS3_ACC_GYRO_OUTX_L_G, raw, sizeof(raw))) return false;
  // Chip burst is gx,gy,gz,ax,ay,az. Wire format is ax,ay,az,gx,gy,gz.
  for (uint8_t i = 0; i < 6; ++i) {
    motion[(i + 3) % 6] = (int16_t)((uint16_t)raw[2*i] | ((uint16_t)raw[2*i+1] << 8));
  }
  return true;
}

// Bluefruit invokes this hook synchronously on its BLE event task. A reconnect
// can reuse the numeric handle before the sampling task next inspects it.
void onBleEvent(ble_evt_t *event) {
  switch (event->header.evt_id) {
    case BLE_GAP_EVT_CONNECTED: {
      ++linkGeneration;
      BLEConnection *conn = Bluefruit.Connection(event->evt.gap_evt.conn_handle);
      if (conn) {
        conn->requestDataLengthUpdate();
        conn->requestMtuExchange(247);
      }
      break;
    }
    case BLE_GAP_EVT_DISCONNECTED:
      ++linkGeneration;
      break;
  }
}

void onCccdWrite(uint16_t, BLECharacteristic *, uint16_t value) {
  if (!(value & BLE_GATT_HVX_NOTIFICATION)) ++linkGeneration;
}

bool startRadio() {
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);
  Bluefruit.autoConnLed(false);
  // One central per pod. The laptop subscribes to both independent peripherals.
  if (!Bluefruit.begin(1, 0)) return false;
  Bluefruit.setName(podName);
  Bluefruit.setTxPower(4);
  Bluefruit.Periph.setConnInterval(6, 12);
  Bluefruit.setEventCallback(onBleEvent);
  if (service.begin() != NRF_SUCCESS) return false;
  dataChar.setProperties(CHR_PROPS_NOTIFY);
  dataChar.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  dataChar.setCccdWriteCallback(onCccdWrite, false);  // Run on the BLE task.
  dataChar.setMaxLen(headerBytes + maxBatch * sizeof(Sample));
  if (dataChar.begin() != NRF_SUCCESS) return false;
  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addName();
  Bluefruit.ScanResponse.addService(service);
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(32, 244);
  return Bluefruit.Advertising.start(0);
}

void writeUsb(const Sample &s, uint32_t seq) {
  if (!Serial.dtr()) return;
  // Use a decimal conversion that works with the core's small printf library.
  uint64_t time64 = ((uint64_t)wraps << 32) | s.timeUs;
  char timeText[21];
  char *digits = timeText + sizeof(timeText) - 1;
  *digits = '\0';
  do {
    *--digits = '0' + time64 % 10;
    time64 /= 10;
  } while (time64);
  char line[224];
#if KNEESENSE_POD_ID == 2
  const int length = snprintf(line, sizeof(line),
      "{\"seq\":%lu,\"t_dev_us\":%s,\"ax\":%d,\"ay\":%d,\"az\":%d,\"gx\":%d,\"gy\":%d,\"gz\":%d,"
      "\"fsr_heel\":%u,\"fsr_mt1\":%u,\"fsr_mt5\":%u,\"fsr_toe\":%u}\n",
      (unsigned long)seq, digits, s.motion[0], s.motion[1], s.motion[2], s.motion[3], s.motion[4], s.motion[5],
      (unsigned)s.fsr[0], (unsigned)s.fsr[1], (unsigned)s.fsr[2], (unsigned)s.fsr[3]);
#else
  const int length = snprintf(line, sizeof(line),
      "{\"seq\":%lu,\"t_dev_us\":%s,\"ax\":%d,\"ay\":%d,\"az\":%d,\"gx\":%d,\"gy\":%d,\"gz\":%d}\n",
      (unsigned long)seq, digits, s.motion[0], s.motion[1], s.motion[2], s.motion[3], s.motion[4], s.motion[5]);
#endif
  // If a USB reader stalls, drop a whole row. A sequence gap exposes the loss.
  if (length > 0 && length < (int)sizeof(line) && Serial.availableForWrite() >= length) {
    Serial.write((const uint8_t *)line, length);
  }
}

// Called with the scheduler suspended. The BLE task cannot free a connection
// or change its generation between subscription lookup and the nonblocking send.
bool enqueueAndNotify(const Sample &s, uint32_t seq, uint8_t flags) {
  const uint16_t handle = Bluefruit.connHandle();
  BLEConnection *conn = Bluefruit.Connection(handle);
  const uint16_t mtu = conn ? conn->getMtu() : 0;
  const uint32_t generation = linkGeneration;
  const bool subscribed = mtu >= 3 + headerBytes + sizeof(Sample) && dataChar.notifyEnabled(handle);
  if (!subscribed || generation != queueGeneration) {
    queued = 0;
    pendingFlags = 0;
    queueGeneration = generation;
  }
  if (!subscribed) return false;
  if (queued == 0) firstSeq = seq;
  if (queued == queueCapacity) {
    head = (head + 1) % queueCapacity;
    ++firstSeq;
    --queued;
    flags |= overflow;
  }
  samples[(head + queued) % queueCapacity] = s;
  ++queued;
  pendingFlags |= flags;

  uint16_t fit = (mtu - 3 - headerBytes) / sizeof(Sample);
  uint8_t n = fit < maxBatch ? fit : maxBatch;
  if (queued < n) return true;

  uint8_t packet[headerBytes + maxBatch * sizeof(Sample)];
  packet[0] = 1;  // Wire protocol v1.
  packet[1] = KNEESENSE_POD_ID;
  packet[2] = n;
  packet[3] = roleFlags | pendingFlags;
  memcpy(packet + 4, &firstSeq, 4);  // nRF52840 is little-endian.
  for (uint8_t i = 0; i < n; ++i) {
    memcpy(packet + headerBytes + i * sizeof(Sample), &samples[(head + i) % queueCapacity], sizeof(Sample));
  }
  // Queue one complete ATT notification directly. When the radio is busy,
  // sd_ble_gatts_hvx returns immediately so USB and the 100 Hz sampler keep running.
  uint16_t bytes = headerBytes + n * sizeof(Sample);
  ble_gatts_hvx_params_t tx = {};
  tx.handle = dataChar.handles().value_handle;
  tx.type = BLE_GATT_HVX_NOTIFICATION;
  tx.p_len = &bytes;
  tx.p_data = packet;
  if (sd_ble_gatts_hvx(handle, &tx) == NRF_SUCCESS) {
    head = (head + n) % queueCapacity;
    firstSeq += n;
    queued -= n;
    pendingFlags = 0;
  }
  return true;
}

bool streamBle(const Sample &s, uint32_t seq, uint8_t flags) {
  if (!radioReady) return false;
  vTaskSuspendAll();
  const bool subscribed = enqueueAndNotify(s, seq, flags);
  xTaskResumeAll();
  return subscribed;
}

void setup() {
  pinMode(LED_RED, OUTPUT);
  pinMode(LED_GREEN, OUTPUT);
  pinMode(LED_BLUE, OUTPUT);
  Serial.begin(115200);
#if KNEESENSE_POD_ID == 2
  analogReadResolution(12);
#endif
  imuReady = configureImu();
  radioReady = startRadio();
  nextTick = micros() + periodUs;
}

void loop() {
  const uint32_t now = micros();
  const int32_t lateness = (int32_t)(now - nextTick);
  if (lateness < 0) {
    delay(1);
    return;
  }
  uint8_t flags = 0;
  if (lateness >= (int32_t)periodUs) {
    flags |= lateTick;
    nextTick = now;
  }
  nextTick += periodUs;
  Sample s;
  s.timeUs = now;
  if (now < previousUs) ++wraps;
  previousUs = now;
  const uint32_t seq = nextSeq++;
  const bool motionOk = imuReady && readMotion(s.motion);
  if (motionOk) {
    memcpy(lastGoodMotion, s.motion, sizeof(lastGoodMotion));
  } else {
    memcpy(s.motion, lastGoodMotion, sizeof(lastGoodMotion));
    flags |= imuError;
  }
#if KNEESENSE_POD_ID == 2
  for (uint8_t i = 0; i < 4; ++i) s.fsr[i] = analogRead(fsrPins[i]);
#endif
  writeUsb(s, seq);
  const bool subscribed = streamBle(s, seq, flags);
  digitalWrite(LED_RED, motionOk && radioReady ? HIGH : LOW);
  digitalWrite(LED_GREEN, subscribed ? LOW : HIGH);
  digitalWrite(LED_BLUE, !subscribed && (millis() / 500) % 2 ? LOW : HIGH);
}
