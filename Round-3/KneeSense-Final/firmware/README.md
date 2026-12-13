# Original XIAO nRF52840 Sense · v1.2

Use these images with the **original Sense board running SoftDevice S140 7.3.0**. The thigh and shank have different roles. Each UF2 is the same application image used by the passing dual-radio transport test. The final software calibrates and synchronizes on the laptop using the existing raw data, sequence numbers and per-board timestamps.

| Board | Image | Signals |
|---|---|---|
| Thigh | [KneeSense_Thigh_v1_2.uf2](KneeSense_Thigh_v1_2.uf2) | Thigh six-axis IMU |
| Shank | [KneeSense_Shank_v1_2.uf2](KneeSense_Shank_v1_2.uf2) | Shank six-axis IMU, heel A0, MT1 A1, MT5 A2, big toe A3 |

A working v1.2 board can be used immediately. To flash a replacement, attach one board over a data-capable USB-C cable. Double-press reset, open the bootloader drive and verify the board and SoftDevice in `INFO_UF2.TXT`. Copy the matching UF2 to that drive. After reboot, check the role in the app’s Bluetooth scan. Repeat for the other module. The cable can power the thigh during off-body tests.

```bash
sha256sum -c SHA256SUMS
```
