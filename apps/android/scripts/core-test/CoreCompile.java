import java.io.BufferedOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.zip.Deflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;
import org.jetbrains.kotlin.buildtools.api.BaseIncrementalCompilationConfiguration;
import org.jetbrains.kotlin.buildtools.api.CompilationResult;
import org.jetbrains.kotlin.buildtools.api.KotlinLogger;
import org.jetbrains.kotlin.buildtools.api.KotlinToolchains;
import org.jetbrains.kotlin.buildtools.api.SourcesChanges;
import org.jetbrains.kotlin.buildtools.api.jvm.JvmPlatformToolchain;
import org.jetbrains.kotlin.buildtools.api.jvm.JvmSnapshotBasedIncrementalCompilationConfiguration;
import org.jetbrains.kotlin.buildtools.api.jvm.operations.JvmCompilationOperation;

/**
 * Kotlin's incremental compiler for core-test.sh, through the Build Tools API (what Gradle's
 * Kotlin plugin uses too). In Java: javac builds it in a second, once per toolchain.
 *
 * <p>CoreCompile {@code <folder>}: compiles the sources that folder/sources lists (paths in the
 * folder, one per line) with the options in folder/args into folder/state: classes.jar, and
 * ic.zip with what the next compile needs. With a folder/seed (an earlier state) it compiles
 * only what the files in folder/changed and folder/removed affect. The paths in ic.zip are
 * relative, so another folder can continue from it. A state is two archives and not thousands
 * of small files: those fill up a file system's metadata (btrfs) when many are kept.
 *
 * <p>Exit status: 0 compiled, 1 errors in the sources, 2 anything else (out of memory, a bug).
 */
public final class CoreCompile {
  public static void main(String[] args) {
    int status = 2;
    try {
      status = compile(Path.of(args[0]).toRealPath());
    } catch (Throwable broken) { // not 1, Java's own status for it: that means errors in the sources
      broken.printStackTrace();
    }
    System.exit(status);
  }

  private static int compile(Path root) throws Exception {
    List<String> arguments = Files.readAllLines(root.resolve("args"));
    List<Path> sources = paths(root, "sources");
    Path build = root.resolve("build");
    Path classes = Files.createDirectories(build.resolve("classes"));
    Path ic = Files.createDirectories(build.resolve("ic"));
    Path seed = root.resolve("seed");
    boolean full = !Files.exists(seed);
    if (!full) {
      unpack(seed.resolve("classes.jar"), classes);
      unpack(seed.resolve("ic.zip"), ic);
    }
    SourcesChanges changes =
        full
            ? SourcesChanges.Unknown.INSTANCE
            : new SourcesChanges.Known(files(root, "changed"), files(root, "removed"));

    KotlinToolchains kotlin =
        KotlinToolchains.loadImplementation(CoreCompile.class.getClassLoader());
    var operation = JvmPlatformToolchain.from(kotlin).jvmCompilationOperationBuilder(sources, classes);
    operation.getCompilerArguments().applyArgumentStrings(arguments);
    // No snapshots of the libraries: core-test.sh never continues from classes that were
    // compiled against others.
    var incremental = operation.snapshotBasedIcConfigurationBuilder(ic, changes, List.of());
    incremental.set(
        JvmSnapshotBasedIncrementalCompilationConfiguration.ASSURED_NO_CLASSPATH_SNAPSHOT_CHANGES,
        !full);
    incremental.set(BaseIncrementalCompilationConfiguration.ROOT_PROJECT_DIR, root);
    incremental.set(BaseIncrementalCompilationConfiguration.MODULE_BUILD_DIR, build);
    incremental.set(BaseIncrementalCompilationConfiguration.FORCE_RECOMPILATION, full);
    // core-test.sh throws the folder away when the compile fails
    incremental.set(BaseIncrementalCompilationConfiguration.BACKUP_CLASSES, false);
    incremental.set(BaseIncrementalCompilationConfiguration.KEEP_IC_CACHES_IN_MEMORY, true);
    operation.set(JvmCompilationOperation.INCREMENTAL_COMPILATION, incremental.build());

    CompilationResult result;
    try (var session = kotlin.createBuildSession()) {
      result =
          session.executeOperation(
              operation.build(), kotlin.createInProcessExecutionPolicy(), new Errors());
    }
    if (result == CompilationResult.COMPILATION_SUCCESS) {
      Path state = Files.createDirectories(root.resolve("state"));
      pack(classes, state.resolve("classes.jar"));
      pack(ic, state.resolve("ic.zip"));
    }
    return switch (result) {
      case COMPILATION_SUCCESS -> 0;
      case COMPILATION_ERROR -> 1;
      default -> 2;
    };
  }

  private static List<Path> paths(Path root, String list) throws IOException {
    return Files.readAllLines(root.resolve(list)).stream().map(root::resolve).toList();
  }

  private static List<File> files(Path root, String list) throws IOException {
    return paths(root, list).stream().map(Path::toFile).toList();
  }

  private static void pack(Path folder, Path archive) throws IOException {
    try (var zip = new ZipOutputStream(new BufferedOutputStream(Files.newOutputStream(archive)));
        var walk = Files.walk(folder)) {
      zip.setLevel(Deflater.BEST_SPEED);
      for (Path file : (Iterable<Path>) walk.filter(Files::isRegularFile).sorted()::iterator) {
        zip.putNextEntry(new ZipEntry(folder.relativize(file).toString()));
        Files.copy(file, zip);
      }
    }
  }

  private static void unpack(Path archive, Path folder) throws IOException {
    try (var zip = new ZipFile(archive.toFile())) {
      Path parent = null;
      var buffer = new byte[16384];
      var entries = zip.entries();
      while (entries.hasMoreElements()) {
        ZipEntry entry = entries.nextElement();
        Path file = folder.resolve(entry.getName());
        if (!file.getParent().equals(parent)) {
          parent = Files.createDirectories(file.getParent());
        }
        try (var content = zip.getInputStream(entry); var target = Files.newOutputStream(file)) {
          for (int n; (n = content.read(buffer)) != -1; ) target.write(buffer, 0, n);
        }
      }
    }
  }

  /** Prints errors, and with OWM_CORE_TEST_DEBUG=1 why the compiler looks at which file. */
  private static final class Errors implements KotlinLogger {
    private final boolean debug = "1".equals(System.getenv("OWM_CORE_TEST_DEBUG"));

    @Override
    public boolean isDebugEnabled() {
      return debug;
    }

    @Override
    public void error(String message, Throwable cause) {
      System.err.println("error: " + message);
      if (cause != null) cause.printStackTrace();
    }

    @Override
    public void warn(String message, Throwable cause) {
      System.err.println("warning: " + message);
    }

    @Override
    public void lifecycle(String message) {
      System.err.println(message);
    }

    @Override
    public void info(String message) {
      if (debug) System.err.println(message);
    }

    @Override
    public void debug(String message) {
      if (debug) System.err.println(message);
    }
  }

  private CoreCompile() {}
}
