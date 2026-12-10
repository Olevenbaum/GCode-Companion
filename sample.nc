%
( G0 = rapid positioning )
( G1 = linear interpolation, feed rate )
( M3 = spindle on, clockwise )
N10 G21 G90 G54       ( metric, absolute, work offset 1 )
N20 M3 S12000         ( spindle 12000 rpm )
N30 G0 X0 Y0 Z5       ( rapid to start position )
N40 G1 Z-2 F200       ( plunge 2mm at 200mm/min )
N50 G1 X50 Y0 F500    ( cut to X50 )
N60 G0 Z5             ( retract )
N70 M5                ( spindle off )
N80 M30               ( program end )
*42
