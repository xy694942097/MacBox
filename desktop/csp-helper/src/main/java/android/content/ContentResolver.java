package android.content;

import android.database.Cursor;
import android.net.Uri;

/** Empty resolver: converted spiders cannot query Android providers or host data. */
public class ContentResolver {
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        return null;
    }
}
