# Standalone C library (no Node.js). make | make ios | make CC=x86_64-w64-mingw32-gcc OS=Windows_NT
CFLAGS ?= -O2 -Wall -Wextra
OUT ?= build
ifeq ($(OS),Windows_NT)
SRC := src/win/ping_win.c
LDLIBS := -liphlpapi -lws2_32
else
SRC := src/core/icmp.c src/posix/socket.c src/posix/ping_posix.c
endif
OBJ := $(SRC:%.c=$(OUT)/%.o)

all: $(OUT)/libpingflux.a $(OUT)/ping

$(OUT)/%.o: %.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -Iinclude -c $< -o $@

$(OUT)/libpingflux.a: $(OBJ)
	$(AR) rcs $@ $^

$(OUT)/ping: examples/ping.c $(OUT)/libpingflux.a
	$(CC) $(CFLAGS) -Iinclude $^ $(LDLIBS) -o $@

# Needs macOS with Xcode
ios:
	$(MAKE) $(OUT)/ios/libpingflux.a OUT=$(OUT)/ios AR="xcrun --sdk iphoneos ar" CC="xcrun --sdk iphoneos clang -arch arm64 -miphoneos-version-min=14.0"

clean:
	rm -rf $(OUT)

.PHONY: all ios clean
