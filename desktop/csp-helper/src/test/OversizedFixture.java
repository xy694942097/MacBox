import com.googlecode.d2j.Method;
import com.googlecode.d2j.dex.writer.DexFileWriter;
import com.googlecode.d2j.reader.Op;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;

/** A legal DEX method can exceed the JVM method size limit after conversion. */
public final class OversizedFixture {
    public static void main(String[] args) throws Exception {
        String parent = "Lcom/github/catvod/crawler/Spider;";
        String name = "Lcom/github/catvod/spider/Oversized;";
        String[] none = new String[0];
        var dex = new DexFileWriter();
        var type = dex.visit(1, name, parent, none);
        var ctor = type.visitMethod(0x10001, new Method(name, "<init>", none, "V"));
        var init = ctor.visitCode();
        init.visitRegister(1);
        init.visitMethodStmt(Op.INVOKE_DIRECT, new int[]{0}, new Method(parent, "<init>", none, "V"));
        init.visitStmt0R(Op.RETURN_VOID);
        init.visitEnd();
        ctor.visitEnd();

        var method = type.visitMethod(1, new Method(name, "homeVideoContent", none, "Ljava/lang/String;"));
        var code = method.visitCode();
        code.visitRegister(2);
        var tick = new Method("Ljava/lang/System;", "nanoTime", none, "J");
        for (int i = 0; i < 17000; i++) code.visitMethodStmt(Op.INVOKE_STATIC, new int[0], tick);
        code.visitConstStmt(Op.CONST_STRING, 0, "{\"list\":[]}");
        code.visitStmt1R(Op.RETURN_OBJECT, 0);
        code.visitEnd();
        method.visitEnd();
        type.visitEnd();
        dex.visitEnd();
        try (var out = new JarOutputStream(Files.newOutputStream(Path.of(args[0])))) {
            out.putNextEntry(new JarEntry("classes.dex"));
            out.write(dex.toByteArray());
        }
    }
}
