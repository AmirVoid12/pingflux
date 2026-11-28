{
  "targets": [
    {
      "target_name": "pingflux_icmp",
      "sources": [
        "native/src/addon.c"
      ],
      "conditions": [
        ["OS=='linux'", {
          "sources": [
            "native/src/ping_posix.c",
            "native/src/icmp.c",
            "native/src/socket.c"
          ],
          "cflags": ["-Wall", "-Wextra", "-O2"],
          "libraries": ["-lm"]
        }],
        ["OS=='win'", {
          "sources": [
            "native/src/ping_win.c"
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
