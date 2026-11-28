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
        }]
      ]
    }
  ]
}
