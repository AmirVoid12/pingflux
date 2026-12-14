{
  "targets": [
    {
      "target_name": "pingflux_icmp",
      "sources": [
        "native/src/binding/addon.c"
      ],
      "include_dirs": ["native/include"],
      "conditions": [
        ["OS=='linux'", {
          "sources": [
            "native/src/posix/ping_posix.c",
            "native/src/core/icmp.c",
            "native/src/posix/socket.c"
          ],
          "cflags": ["-Wall", "-Wextra", "-O2"],
          "libraries": ["-lm"]
        }],
        ["OS=='mac'", {
          "sources": [
            "native/src/posix/ping_posix.c",
            "native/src/core/icmp.c",
            "native/src/posix/socket.c"
          ],
          "xcode_settings": {
            "MACOSX_DEPLOYMENT_TARGET": "10.15",
            "OTHER_CFLAGS": ["-Wall", "-Wextra", "-O2"]
          }
        }],
        ["OS=='ios'", {
          "sources": [
            "native/src/posix/ping_posix.c",
            "native/src/core/icmp.c",
            "native/src/posix/socket.c"
          ],
          "xcode_settings": {
            "IPHONEOS_DEPLOYMENT_TARGET": "13.0",
            "OTHER_CFLAGS": ["-Wall", "-Wextra", "-O2"]
          }
        }],
        ["OS=='win'", {
          "sources": [
            "native/src/win/ping_win.c"
          ],
          "defines": [
            "WIN32_LEAN_AND_MEAN",
            "_WINSOCK_DEPRECATED_NO_WARNINGS",
            "_CRT_SECURE_NO_WARNINGS"
          ],
          "libraries": ["iphlpapi.lib", "ws2_32.lib"]
        }]
      ]
    }
  ]
}
