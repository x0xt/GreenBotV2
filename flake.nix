{
  description = "GreenBotV2 — Discord bot for The Green Web";

  # The fleet repo (x0xt/fleet) takes this flake as an input and runs the package on bot-01.
  # Build:  nix build .#greenbot      Run:  cd <state dir> && <out>/bin/greenbot
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
      lib = pkgs.lib;
      nodejs = pkgs.nodejs_22;

      # @tensorflow/tfjs-node's install script downloads this at `npm install` time; Nix builds have no
      # network, so it's fetched here and dropped where the script looks first (deps/lib), and the
      # script then builds its native binding from source against it.
      libtensorflow = pkgs.fetchurl {
        url = "https://storage.googleapis.com/tensorflow/libtensorflow/libtensorflow-cpu-linux-x86_64-2.9.1.tar.gz";
        hash = "sha256-f1ENJUbj214QsdEZRjaJAD1YeEKJKtPJW8pRz4KCAXM=";
      };

      # v2.6.0 image filter's nudity model: Falconsai/nsfw_image_detection (Apache-2.0) as ONNX, pinned revision.
      # Its own store path, so code releases don't re-ship its 343 MB. Read by filter/nsfwModel.js.
      nsfwModel = pkgs.fetchurl {
        name = "falconsai-nsfw-image-detection.onnx";
        url = "https://huggingface.co/onnx-community/nsfw_image_detection-ONNX/resolve/1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5/onnx/model.onnx";
        sha256 = "a4316a4fb750169ac4fcabaabee1fcbd982b0ee8c0cc63fe3e944954bb9a7d9c";
      };

      version = (lib.importJSON ./package.json).version;

      # Split in two so a code change ships a few hundred KB, not ~800 MB:
      #  - greenbot-deps: node_modules only (rebuilt only when package-lock.json changes)
      #  - greenbot: the bot's own files + a symlink to the deps
      # The app version is blanked out of the deps' inputs and name: before 2.5.2 every version bump made a
      # "new" ~800 MB node_modules that had to be rebuilt and copied to bot-01 in full (~20 min on home upload).
      # Stripped at eval time: builtins.toFile is addressed by content, so the same deps give the same path.
      stripVersion = j: j // { version = "0.0.0"; } // lib.optionalAttrs (j ? packages) {
        packages = j.packages // { "" = (j.packages."" or { }) // { version = "0.0.0"; }; };
      };
      depsSrc = pkgs.linkFarm "greenbot-deps-src" [
        { name = "package.json"; path = builtins.toFile "package.json" (builtins.toJSON (stripVersion (lib.importJSON ./package.json))); }
        { name = "package-lock.json"; path = builtins.toFile "package-lock.json" (builtins.toJSON (stripVersion (lib.importJSON ./package-lock.json))); }
      ];
      greenbot-deps = pkgs.buildNpmPackage {
        pname = "greenbot-deps";
        version = "0.0.0";
        inherit nodejs;
        src = depsSrc;
        # v2.7.0: no npmDepsHash. importNpmLock fetches each package by the integrity hash already in
        # package-lock.json, so a lockfile change (a Dependabot PR) builds with no hand-edited hash.
        npmDeps = pkgs.importNpmLock {
          package = stripVersion (lib.importJSON ./package.json);
          packageLock = stripVersion (lib.importJSON ./package-lock.json);
        };
        # The stock hook compiles native addons against nixpkgs' default Node (24); ours runs on 22, and
        # better-sqlite3 (V8 API, not N-API) then fails to load: undefined symbol. Build the hook with our Node.
        npmConfigHook = (pkgs.callPackages (pkgs.path + "/pkgs/build-support/node/import-npm-lock/hooks") { inherit nodejs; }).npmConfigHook;
        dontNpmBuild = true;     # no build step — plain ESM
        npmInstallFlags = [ "--omit=dev" ];

        # setuptools: sqlite3 pulls in an old node-gyp (8.x) that imports distutils, gone from Python 3.12+
        nativeBuildInputs = [ (pkgs.python3.withPackages (p: [ p.setuptools ])) pkgs.autoPatchelfHook ];
        buildInputs = [ pkgs.stdenv.cc.cc.lib ];   # libstdc++ for the prebuilt libtensorflow / sharp libvips

        # The npm hook's own `npm rebuild` would run tfjs-node's install script before we can place
        # libtensorflow, so it skips scripts; they run below, after the library is in deps/lib.
        npmRebuildFlags = [ "--ignore-scripts" ];
        # preBuild, not postConfigure: importNpmLock's hook is itself a postConfigure hook and runs after a
        # postConfigure string, i.e. before node_modules exists.
        preBuild = ''
          tfdir=node_modules/@tensorflow/tfjs-node/deps
          mkdir -p $tfdir
          tar xzf ${libtensorflow} -C $tfdir
          # onnxruntime-node's install script would download CUDA binaries; the CPU library is in the package
          export ONNXRUNTIME_NODE_INSTALL=skip
          npm rebuild --offline
          # keep only onnxruntime's linux-x64 CPU library: other platforms are dead weight and the CUDA/TensorRT
          # providers need libcuda, which autoPatchelf can't satisfy
          ort=node_modules/onnxruntime-node/bin/napi-v6
          find $ort -mindepth 1 -maxdepth 1 ! -name linux -exec rm -rf {} +
          find $ort/linux -mindepth 1 -maxdepth 1 ! -name x64 -exec rm -rf {} +
          rm -f $ort/linux/x64/libonnxruntime_providers_{cuda,tensorrt}.so
          # musl (Alpine) builds: unused on glibc and unpatchable by autoPatchelf. sharp ships them as @img/*linuxmusl*,
          # better-sqlite3 >= 12.x as prebuilds/linuxmusl-*.node (Dependabot #1, 2026-12-20, broke the build until this)
          rm -rf node_modules/@img/*linuxmusl*
          find node_modules -path '*/prebuilds/*musl*' -prune -exec rm -rf {} +
          rm -rf $tfdir/include                  # C headers, only needed to compile the binding
        '';

        installPhase = ''
          runHook preInstall
          mkdir -p $out && cp -r node_modules $out/
          runHook postInstall
        '';
      };

      greenbot = pkgs.stdenvNoCC.mkDerivation {
        pname = "greenbot";
        inherit version;
        src = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./package.json ./deploy-commands.js ./src ./filter ./scripts ./data ./memory ./medias/lobotomy.gif
          ];
        };
        installPhase = ''
          runHook preInstall
          app=$out/lib/greenbot
          mkdir -p $app $out/bin
          cp -r package.json deploy-commands.js src filter scripts $app/
          ln -s ${greenbot-deps}/node_modules $app/node_modules
          mkdir -p $app/seed
          cp -r data $app/seed/data
          cp -r memory $app/seed/memory
          mkdir -p $app/medias && cp medias/lobotomy.gif $app/medias/

          # The bot resolves data/, memory/, logs/ and medias/ against its working directory, so it is
          # run from a writable state dir. This wrapper seeds it on first run, then starts the bot.
          cat > $out/bin/greenbot <<EOF
          #!${pkgs.runtimeShell}
          set -e
          [ -n "\$(ls -A data 2>/dev/null)" ]   || { mkdir -p data;   cp -r --no-preserve=mode $app/seed/data/.   data/; }
          [ -n "\$(ls -A memory 2>/dev/null)" ] || { mkdir -p memory; cp -r --no-preserve=mode $app/seed/memory/. memory/; }
          mkdir -p logs medias/pool
          ln -sfn $app/medias/lobotomy.gif medias/lobotomy.gif
          export NODE_ENV=production
          export GREENBOT_NSFW_MODEL=${nsfwModel}
          exec ${nodejs}/bin/node $app/src/index.js
          EOF
          chmod +x $out/bin/greenbot
          runHook postInstall
        '';
        meta.mainProgram = "greenbot";
      };
      # v2.7.0: filter regression set (tests/fixtures/manifest.json). The `url` fixtures (public-domain paintings) are
      # fetched here, pinned by hash, so the tests run offline in the sandbox.
      manifest = lib.importJSON ./tests/fixtures/manifest.json;
      fixtureDir = pkgs.linkFarm "greenbot-filter-fixtures" (map (i: {
        name = i.name;
        path = pkgs.fetchurl {
          name = "greenbot-fixture-${i.name}";
          inherit (i) url hash;
          curlOptsList = [ "-A" "greenbot-filter-tests/1.0 (https://github.com/x0xt/GreenBotV2)" ];   # Wikimedia wants a UA
        };
      }) (lib.filter (i: i ? url) manifest.items));

      # `nix flake check` = every test in tests/, with the real models and fixtures. CI runs this on every PR
      # (Dependabot's included), and it must pass before a dependency or model update can reach bot-01.
      tests = pkgs.runCommand "greenbot-tests" {
        nativeBuildInputs = [ nodejs ];
        src = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [ ./package.json ./src ./filter ./tests ./scripts ];
        };
      } ''
        cp -r $src work && chmod -R u+w work && cd work
        ln -s ${greenbot-deps}/node_modules node_modules
        export HOME=$TMPDIR GREENBOT_NSFW_MODEL=${nsfwModel} FILTER_FIXTURE_DIR=${fixtureDir} FILTER_FIXTURES_REQUIRED=1
        node --test --test-reporter=spec tests/*.test.js 2>&1 | grep -v -e 'oneDNN' -e 'cpu_feature_guard' -e 'DeprecationWarning' -e 'trace-deprecation'
        test ''${PIPESTATUS[0]} -eq 0
        touch $out
      '';
    in {
      packages.${system} = { inherit greenbot greenbot-deps nsfwModel; default = greenbot; };
      checks.${system} = { inherit tests greenbot; };
    };
}
